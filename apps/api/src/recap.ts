import type { Node, RecapJob, RecapJobState, RecapScript } from "@burrowai/types";
import { assembleRecap, removeRecapAudio, sweepRecapFiles, synthesizeTurn } from "./audio.ts";
import {
  allRecapIds,
  clearRecapError,
  createRecap,
  deleteRecapRow,
  getBurrow,
  getRecap,
  incompleteRecaps,
  readProviderConfigs,
  readTtsConfig,
  recapById,
  setRecapAudio,
  setRecapError,
  setRecapScript,
} from "./db.ts";
import {
  askStructured,
  chatCompletion,
  parseJsonReply,
  type ChatMessage,
  type Checked,
  type ProviderConfig,
} from "./llm.ts";
import { notify } from "./push.ts";
import {
  checkCritique,
  checkScript,
  criticMessages,
  ISSUES_FORMAT,
  recapSnapshot,
  recapWords,
  SCRIPT_FORMAT,
  writerMessages,
  type Issue,
} from "./recap-script.ts";
import { failureReason, wordCount } from "./text.ts";
import { trace, type Trace } from "./trace.ts";

type Job = {
  recapId: string;
  burrowId: string;
  userId: string;
  email: string;
  state: RecapJobState;
  detail: string;
  trigger: "recap" | "retry";
  abort: AbortController;
  // Present on boot: the accepted script is reused, so only audio is rebuilt.
  resumeScript?: string;
};

type StartedRecap = { job: Job } | { error: string; status: 400 | 404 | 409 };

const MAX_REVIEW_ROUNDS = 3;

// One live job per burrow, in memory only. A ready job is removed; a failed one
// stays so the UI can show the error and offer a fresh attempt.
const jobs = new Map<string, Job>();

export const recapJob = (burrowId: string) => jobs.get(burrowId) ?? null;

// One wire shape for the live job, so the route does not rebuild it.
export const jobView = (job: Job): RecapJob => ({
  recapId: job.recapId,
  state: job.state,
  detail: job.detail,
});

export function cancelRecaps(burrowId: string) {
  jobs.get(burrowId)?.abort.abort("cancel");
}

export function cancelRecap(burrowId: string, recapId: string) {
  const job = jobs.get(burrowId);
  if (job?.recapId === recapId) job.abort.abort("cancel");
}

const blocking = (issues: Issue[]) => issues.filter((issue) => issue.severity !== "minor");

const advance = (job: Job, state: RecapJobState, detail: string) => {
  job.state = state;
  job.detail = detail;
  trace.event("run.progress", { line: detail });
};

// Provider output is untrusted even with a schema request: validate, then give
// one repair attempt with the concrete errors, then fail.
const askJson = <T>(
  model: ProviderConfig,
  messages: ChatMessage[],
  format: Record<string, unknown>,
  check: (value: unknown) => Checked<T>,
  signal: AbortSignal,
): Promise<T> =>
  askStructured({
    label: "Recap model",
    messages,
    request: async (conversation) =>
      (
        await chatCompletion(model, conversation, {
          signal,
          responseFormat: format,
          timeoutMessage: "Recap model timed out",
        })
      ).content,
    check: (replyContent) => check(parseJsonReply(replyContent)),
    onInvalid: (errors) => trace.event("validate.errors", { errors }),
  });

const resumedScript = (job: Job, runTrace: Trace): RecapScript => {
  const checked = checkScript(JSON.parse(job.resumeScript ?? "null"));
  if (checked.errors) throw new Error("Stored recap script is invalid.");
  runTrace.set({ turns: checked.value.turns.length, words: recapWords(checked.value) });
  advance(job, "synthesizing", "Resuming the audio");
  return checked.value;
};

// The writer drafts, then the critic blocks until nothing major is left. Every
// round is its own span, so a review can be read without guessing call order.
async function draftScript(
  job: Job,
  nodes: Node[],
  runTrace: Trace,
  signal: AbortSignal,
): Promise<RecapScript> {
  if (nodes.length < 2) throw new Error("Not enough burrow to recap.");
  const model = readProviderConfigs(job.userId).model;
  if (!model) throw new Error("Model not configured. Add one in Settings.");
  const snapshot = recapSnapshot(nodes);
  runTrace.set({
    snapshotCards: snapshot.cards,
    snapshotWords: wordCount(snapshot.text),
    ...(snapshot.omitted ? { omittedCards: snapshot.omitted } : {}),
  });
  advance(
    job,
    "drafting",
    snapshot.omitted
      ? `Writing the script · omitted ${snapshot.omitted} older cards`
      : "Writing the script",
  );

  const write = (round: number, current?: RecapScript, issues: Issue[] = []) =>
    runTrace.traced(
      "recap.writer",
      { round, revision: Boolean(current), cards: snapshot.cards },
      () =>
        askJson(
          model,
          writerMessages(snapshot.text, current, issues),
          SCRIPT_FORMAT,
          checkScript,
          signal,
        ),
      (accepted) => ({
        title: accepted.title,
        turns: accepted.turns.length,
        words: recapWords(accepted),
      }),
    );

  // The writer always goes first; the critic only reacts to a script.
  let script = await write(1);
  let rounds = 1;
  for (; rounds <= MAX_REVIEW_ROUNDS; rounds++) {
    advance(job, "reviewing", `Review round ${rounds}`);
    const issues = await runTrace.traced(
      "recap.critic",
      { round: rounds, turns: script.turns.length, words: recapWords(script) },
      () =>
        askJson(
          model,
          criticMessages(snapshot.text, script),
          ISSUES_FORMAT,
          checkCritique,
          signal,
        ),
      (found) => ({
        issues: found.length,
        blockers: found.filter((issue) => issue.severity === "blocker").length,
        majors: found.filter((issue) => issue.severity === "major").length,
        minors: found.filter((issue) => issue.severity === "minor").length,
        categories: [...new Set(found.map((issue) => issue.category))],
        problems: found.map((issue) => issue.problem),
      }),
    );
    const majors = blocking(issues);
    if (majors.length === 0) break;
    if (rounds === MAX_REVIEW_ROUNDS) {
      throw new Error(`Recap failed review: ${majors[0].problem}`);
    }
    advance(job, "drafting", `Revising, round ${rounds}`);
    script = await write(rounds, script, issues);
  }

  // Boundary one: a non-empty script means accepted, never a draft.
  setRecapScript(job.recapId, JSON.stringify(script));
  runTrace.set({ rounds, turns: script.turns.length, words: recapWords(script) });
  return script;
}

async function synthesizeAudio(
  job: Job,
  script: RecapScript,
  tts: ProviderConfig,
  signal: AbortSignal,
): Promise<{ audioPath: string }> {
  const wavs: Buffer[] = [];
  for (const [index, turn] of script.turns.entries()) {
    advance(job, "synthesizing", `Turn ${index + 1} of ${script.turns.length}`);
    wavs.push(await synthesizeTurn(tts, turn.speaker, turn.text, signal));
  }
  advance(job, "assembling", "Assembling the audio");
  return assembleRecap(job.recapId, wavs);
}

async function produce(job: Job, runTrace: Trace): Promise<void> {
  const { userId, recapId, burrowId } = job;
  const signal = job.abort.signal;
  const started = getBurrow(userId, burrowId);
  if (!started) throw new Error("Burrow deleted");

  const script = job.resumeScript
    ? resumedScript(job, runTrace)
    : await draftScript(job, started.nodes, runTrace, signal);

  const tts = readTtsConfig(userId);
  if (!tts) throw new Error("Speech is not configured. Add a speech endpoint in Settings.");
  const { audioPath } = await synthesizeAudio(job, script, tts, signal);
  // A burrow deleted mid-assembly cascaded the row away; do not leave a file.
  if (!recapById(recapId)) throw new Error("Burrow deleted");
  // Boundary two: a non-null path means playable, never a half file.
  setRecapAudio(recapId, audioPath);
  void notify("recap", userId, burrowId, { recapId }).catch(() => undefined);
}

function launch(job: Job) {
  jobs.set(job.burrowId, job);
  void trace.run(
    { name: "recap", trigger: job.trigger, email: job.email, burrowId: job.burrowId },
    async (runTrace) => {
      // Link the row before any model call, so a failure still points at it.
      runTrace.set({ recap: job.recapId, ...(job.resumeScript ? { resumed: true } : {}) });
      try {
        await produce(job, runTrace);
        jobs.delete(job.burrowId);
        runTrace.end("ok");
      } catch (error) {
        const cancelled = job.abort.signal.aborted;
        // Audio from a failed attempt is never playable; temp files go too.
        removeRecapAudio(job.recapId);
        if (cancelled) {
          // A cancelled draft is not durable state: drop it and leave no error.
          if (!recapById(job.recapId)?.script) deleteRecapRow(job.recapId);
          jobs.delete(job.burrowId);
          runTrace.end("cancelled");
        } else {
          const reason = failureReason(error);
          job.state = "failed";
          job.detail = reason;
          // Keep the row, even an empty draft: "no row" means never asked, so a
          // failed attempt must stay visible with its reason after a restart.
          setRecapError(job.recapId, reason);
          // A failure is terminal for a background job, so it gets the same
          // best-effort push as a finished podcast. Cancels stay silent.
          void notify("recap-failure", job.userId, job.burrowId, {
            recapId: job.recapId,
          }).catch(() => undefined);
          runTrace.fail(error);
        }
      }
    },
  );
}

export function startRecap(userId: string, email: string, burrowId: string): StartedRecap {
  const view = getBurrow(userId, burrowId);
  if (!view) return { error: "burrow not found", status: 404 };
  if (view.nodes.length < 2) return { error: "There isn't enough in this burrow to recap yet.", status: 400 };
  const running = jobs.get(burrowId);
  if (running && running.state !== "failed") {
    return { error: "A recap is already being made.", status: 409 };
  }

  const recap = createRecap(userId, burrowId);
  if (!recap) return { error: "burrow not found", status: 404 };
  const job: Job = {
    recapId: recap.id,
    burrowId,
    userId,
    email,
    state: "drafting",
    detail: "Writing the script",
    trigger: "recap",
    abort: new AbortController(),
  };
  launch(job);
  return { job };
}

// Retry reuses the failed row instead of adding another one, so the sheet's
// single entry moves from "failed" to live progress and back to ready. An
// accepted script only rebuilds audio; an empty draft runs the model again.
export function retryRecap(
  userId: string,
  email: string,
  burrowId: string,
  recapId: string,
): StartedRecap {
  const view = getBurrow(userId, burrowId);
  if (!view) return { error: "burrow not found", status: 404 };
  const stored = getRecap(userId, burrowId, recapId);
  if (!stored) return { error: "recap not found", status: 404 };
  if (stored.audioPath) return { error: "This recap already has audio.", status: 409 };
  if (!stored.error) return { error: "Only a failed recap can be retried.", status: 409 };
  const running = jobs.get(burrowId);
  if (running && running.state !== "failed") {
    return { error: "A recap is already being made.", status: 409 };
  }
  // A scripted failure only needs speech, even if the burrow shrank since.
  if (!stored.script && view.nodes.length < 2) {
    return { error: "Not enough burrow to recap.", status: 400 };
  }

  clearRecapError(recapId);
  const job: Job = {
    recapId,
    burrowId,
    userId,
    email,
    state: stored.script ? "synthesizing" : "drafting",
    detail: stored.script ? "Resuming the audio" : "Writing the script",
    trigger: "retry",
    abort: new AbortController(),
    ...(stored.script ? { resumeScript: stored.script } : {}),
  };
  launch(job);
  return { job };
}

// Boot: temp files are never playable, audio without a row is unreachable, and
// unfinished rows are requeued from the database. A scripted row only rebuilds
// audio; an empty row starts over.
export function resumeRecaps() {
  sweepRecapFiles(allRecapIds());
  const unfinished = incompleteRecaps();
  const newestPerBurrow = new Map<string, (typeof unfinished)[number]>();
  for (const recap of unfinished) newestPerBurrow.set(recap.burrowId, recap);

  // Superseded drafts carry no accepted content; scripted rows stay visible.
  for (const recap of unfinished) {
    if (newestPerBurrow.get(recap.burrowId)?.id !== recap.id && !recap.script) {
      deleteRecapRow(recap.id);
    }
  }

  for (const recap of newestPerBurrow.values()) {
    if (jobs.has(recap.burrowId)) continue;
    launch({
      recapId: recap.id,
      burrowId: recap.burrowId,
      userId: recap.userId,
      email: recap.email,
      state: recap.script ? "synthesizing" : "drafting",
      detail: recap.script ? "Resuming the audio" : "Writing the script",
      trigger: "recap",
      abort: new AbortController(),
      ...(recap.script ? { resumeScript: recap.script } : {}),
    });
  }
}
