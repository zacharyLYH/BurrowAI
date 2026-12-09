import type { RecapJob, RecapJobState, RecapScript } from "@burrowai/types";
import { assembleRecap, removeRecapAudio, sweepRecapFiles, synthesizeTurn } from "./audio.ts";
import {
  createRecap,
  deleteRecapRow,
  getBurrow,
  incompleteRecaps,
  readProviderConfigs,
  readTtsConfig,
  recapById,
  setRecapAudio,
  setRecapError,
  setRecapScript,
} from "./db.ts";
import { chatCompletion, type ChatMessage, type ProviderConfig } from "./llm.ts";
import { notify } from "./push.ts";
import {
  checkCritique,
  checkScript,
  criticMessages,
  ISSUES_FORMAT,
  recapSnapshot,
  recapWords,
  SCRIPT_FORMAT,
  words,
  writerMessages,
  type Checked,
  type Issue,
} from "./recap-script.ts";
import { trace, type Trace } from "./trace.ts";

type Job = {
  recapId: string;
  burrowId: string;
  userId: string;
  email: string;
  state: RecapJobState;
  detail: string;
  abort: AbortController;
  // Present on boot: the accepted script is reused, so only audio is rebuilt.
  resumeScript?: string;
};

type StartedRecap = { job: Job } | { error: string; status: 400 | 404 | 409 };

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

const failureReason = (error: unknown) => (error instanceof Error ? error.message : "Failed");
const blocking = (issues: Issue[]) => issues.filter((issue) => issue.severity !== "minor");

const advance = (job: Job, state: RecapJobState, detail: string) => {
  job.state = state;
  job.detail = detail;
  trace.event("run.progress", { line: detail });
};

const jsonOf = (content: string): unknown => {
  try {
    return JSON.parse(content);
  } catch {
    const start = content.indexOf("{");
    const end = content.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(content.slice(start, end + 1));
    } catch {
      return null;
    }
  }
};

// Provider output is untrusted even with a schema request: validate, then give
// one repair attempt with the concrete errors, then fail.
async function askJson<T>(
  model: ProviderConfig,
  messages: ChatMessage[],
  format: Record<string, unknown>,
  check: (value: unknown) => Checked<T>,
  signal: AbortSignal,
): Promise<T> {
  const attempt = async (conversation: ChatMessage[]) => {
    const reply = await chatCompletion(model, conversation, {
      signal,
      responseFormat: format,
      timeoutMessage: "Recap model timed out",
    });
    return { content: reply.content, checked: check(jsonOf(reply.content)) };
  };

  const first = await attempt(messages);
  if (first.checked.errors === undefined) return first.checked.value;
  trace.event("validate.errors", { errors: first.checked.errors });
  const repaired = await attempt([
    ...messages,
    { role: "assistant", content: first.content },
    {
      role: "user",
      content: `That reply was invalid: ${first.checked.errors.join("; ")}. Return the corrected JSON only.`,
    },
  ]);
  if (repaired.checked.errors !== undefined) {
    throw new Error(
      `Recap model returned invalid JSON: ${repaired.checked.errors.slice(0, 3).join("; ")}`,
    );
  }
  return repaired.checked.value;
}

async function produce(job: Job, runTrace: Trace): Promise<void> {
  const { userId, recapId, burrowId } = job;
  const signal = job.abort.signal;
  const started = getBurrow(userId, burrowId);
  if (!started) throw new Error("Burrow deleted");

  let script: RecapScript;

  if (job.resumeScript) {
    const checked = checkScript(JSON.parse(job.resumeScript));
    if (checked.errors) throw new Error("Stored recap script is invalid.");
    script = checked.value;
    runTrace.set({ turns: script.turns.length, words: recapWords(script) });
    advance(job, "synthesizing", "Resuming the audio");
  } else {
    if (started.nodes.length < 2) throw new Error("Not enough burrow to recap.");
    const model = readProviderConfigs(userId).model;
    if (!model) throw new Error("Model not configured. Add one in Settings.");
    const snapshot = recapSnapshot(started.nodes);
    runTrace.set({
      snapshotCards: snapshot.cards,
      snapshotWords: words(snapshot.text),
      ...(snapshot.omitted ? { omittedCards: snapshot.omitted } : {}),
    });
    advance(
      job,
      "drafting",
      snapshot.omitted
        ? `Writing the script · omitted ${snapshot.omitted} older cards`
        : "Writing the script",
    );

    // One span per agent turn. The provider attempt spans nest under these, so a
    // review round can be read without guessing which model call was which.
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
    script = await write(1);
    let rounds = 1;
    for (; rounds <= 3; rounds++) {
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
      if (rounds === 3) {
        throw new Error(`Recap failed review: ${majors[0].problem}`);
      }
      advance(job, "drafting", `Revising, round ${rounds}`);
      script = await write(rounds, script, issues);
    }

    // Boundary one: a non-empty script means accepted, never a draft.
    setRecapScript(recapId, JSON.stringify(script));
    runTrace.set({ rounds, turns: script.turns.length, words: recapWords(script) });
  }

  const tts = readTtsConfig(userId);
  if (!tts) throw new Error("Speech is not configured. Add a speech endpoint in Settings.");
  const wavs: Buffer[] = [];
  for (const [index, turn] of script.turns.entries()) {
    advance(job, "synthesizing", `Turn ${index + 1} of ${script.turns.length}`);
    wavs.push(await synthesizeTurn(tts, turn.speaker, turn.text, signal));
  }

  advance(job, "assembling", "Assembling the audio");
  const { audioPath } = await assembleRecap(recapId, wavs);
  // A burrow deleted mid-assembly cascaded the row away; do not leave a file.
  if (!recapById(recapId)) throw new Error("Burrow deleted");
  // Boundary two: a non-null path means playable, never a half file.
  setRecapAudio(recapId, audioPath);
  void notify("recap", userId, burrowId).catch(() => undefined);
}

function launch(job: Job) {
  jobs.set(job.burrowId, job);
  void trace.run(
    { name: "recap", trigger: "recap", email: job.email, burrowId: job.burrowId },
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
          runTrace.fail(error);
        }
      }
    },
  );
}

export function startRecap(userId: string, email: string, burrowId: string): StartedRecap {
  const view = getBurrow(userId, burrowId);
  if (!view) return { error: "burrow not found", status: 404 };
  if (view.nodes.length < 2) return { error: "Not enough burrow to recap.", status: 400 };
  const running = jobs.get(burrowId);
  if (running && running.state !== "failed") {
    return { error: "A recap is already generating.", status: 409 };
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
    abort: new AbortController(),
  };
  launch(job);
  return { job };
}

// Boot: temp files are never playable, and unfinished rows are requeued from
// the database. A scripted row only rebuilds audio; an empty row starts over.
export function resumeRecaps() {
  sweepRecapFiles();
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
      abort: new AbortController(),
      ...(recap.script ? { resumeScript: recap.script } : {}),
    });
  }
}
