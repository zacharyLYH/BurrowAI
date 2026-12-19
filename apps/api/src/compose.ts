import { TITLE_MAX } from "@burrowai/types";
import { jsonSchemaFormat, parseJsonReply, type Checked } from "./llm.ts";
import { languageErrors } from "./language.ts";
import { isRecord } from "./text.ts";

// Static checks own language, substance, format, links, and the windup. The
// critic owns the style rules and grounding. The legacy classes stay in the
// union so old fixtures and stored issues still parse.
export const STATIC_FAILURE_CLASSES = ["language", "substance", "format", "links", "length"] as const;

export const STYLE_FAILURE_CLASSES = [
  "core",
  "depth",
  "delivery",
  "framing",
  "calibration",
  "jargon",
  "mental-model",
  "llm-smell",
  "reader-question",
  "power-of-3",
  "concreteness",
  "example",
  "formatting",
] as const;

export const CRITIC_FAILURE_CLASSES = [...STYLE_FAILURE_CLASSES, "grounding"] as const;

export const FAILURE_CLASSES = [
  ...STATIC_FAILURE_CLASSES,
  ...STYLE_FAILURE_CLASSES,
  "grounding",
  "off-topic",
] as const;

export type FailureClass = (typeof FAILURE_CLASSES)[number];
export type CriticFailureClass = (typeof CRITIC_FAILURE_CLASSES)[number];

export type AnswerIssue = {
  failureClass: FailureClass;
  problem: string;
};

// Identity failures are about what the card is, not how it reads. They need a
// fresh generation; everything else can repair the draft it already has.
const IDENTITY_FAILURE_CLASSES = new Set<FailureClass>([
  "language",
  "substance",
  "off-topic",
]);

export type BounceBranch = "repair" | "restart";

export const bounceBranchOf = (issues: AnswerIssue[]): BounceBranch =>
  issues.some((issue) => IDENTITY_FAILURE_CLASSES.has(issue.failureClass))
    ? "restart"
    : "repair";

// The critic returns the card's header and its blocking issues in one call.
export type AnswerReview = {
  title: string;
  followups: string[];
  blockingIssues: AnswerIssue[];
  minorIssues: string[];
  // Why this card bounced, in the critic's own words. Empty when it accepts.
  revisionSummary: string;
};

export const followupLimits = (isRootAsk: boolean) => (isRootAsk ? [3, 5] : [2, 3]);
const MAX_BLOCKING_ISSUES = 8;
const MAX_MINOR_ISSUES = 20;
const MAX_REVISION_SUMMARY_CHARS = 600;

// The schema descriptions are the critic rubric the model sees. Keep them
// concrete: the class name alone is not enough for a provider to calibrate.
const CRITIC_CLASS_DESCRIPTIONS: Record<CriticFailureClass, string> = {
  core: "No clear central idea; opens with setup, a generic frame, or a tour instead of the point.",
  depth:
    "Answers beyond the question: a topic map, side paths, or extra material that does not serve the answer.",
  delivery:
    "The story jumps, backtracks, or takes parallel tangents; the reader has to re-read to follow the order.",
  framing:
    "Defines the idea by what it is not, or ends a load-bearing sentence or title on 'not X,' so the wrong model gets the emphasis. State the actor and action directly. When correcting, put the wrong model first in its own sentence, then the true mechanism. One ordinary negation is fine; a repeated pattern is a blocker.",
  calibration: "Assumes more or less than the question's level.",
  jargon: "A load-bearing term lands before the intuition.",
  "mental-model":
    "Facts or a tour, no transferable model; the reader cannot retell it or apply it to a new case.",
  "llm-smell":
    "Equal-weight fact lists, abstract nouns doing the work of actors, or talking without a concrete referent.",
  "reader-question":
    "A Socratic quiz, a riddle, a generic 'Have you ever wondered', or a question not answered immediately. A real reader question or deeper paradox is good.",
  "power-of-3":
    "A decorative three-part rhythm that adds no information. A real three-step process is fine.",
  concreteness:
    "A generic start or end; no concrete test, consequence, or decision rule.",
  example:
    "Stacked analogies, more than one 101-level example, or an analogy that never maps back to the mechanism.",
  formatting:
    "A wall of prose when the content has parts, steps, a real comparison, or a process/relationship a diagram would make clearer; a second encoding that repeats the prose; a diagram that contradicts the prose or adds entities or facts absent from it; or decorative over-formatting.",
  grounding:
    "A factual claim contradicts the evidence or is invented. Missing citation alone is not a blocker.",
};

const issueFieldSchema = (failureClass: CriticFailureClass) => ({
  type: "string",
  description: `${CRITIC_CLASS_DESCRIPTIONS[failureClass]} Leave empty when the rule passes; write one concrete problem when it fails.`,
});

export const answerReviewFormat = (isRootAsk: boolean) => {
  const [minFollowups, maxFollowups] = followupLimits(isRootAsk);
  return jsonSchemaFormat(isRootAsk ? "answer_review_root" : "answer_review_child", {
    type: "object",
    additionalProperties: false,
    required: ["title", "followups", "blockingIssues", "minorIssues", "revisionSummary"],
    properties: {
      title: {
        type: "string",
        minLength: 1,
        maxLength: TITLE_MAX,
        description: "Concrete subject or conclusion, at most 80 characters.",
      },
      followups: {
        type: "array",
        minItems: minFollowups,
        maxItems: maxFollowups,
        items: { type: "string", minLength: 1 },
        description:
          "Standalone questions that name their subject and open the next block.",
      },
      blockingIssues: {
        type: "object",
        additionalProperties: false,
        required: [...CRITIC_FAILURE_CLASSES],
        properties: Object.fromEntries(
          CRITIC_FAILURE_CLASSES.map((failureClass) => [
            failureClass,
            issueFieldSchema(failureClass),
          ]),
        ),
        description:
          "One field per style rule. The class descriptions define each rule. Put one concrete problem in the field that fails; leave the rest empty.",
      },
      minorIssues: {
        type: "array",
        maxItems: MAX_MINOR_ISSUES,
        items: { type: "string" },
        description: "Nits that never stop a card. One short sentence each.",
      },
      revisionSummary: {
        type: "string",
        maxLength: MAX_REVISION_SUMMARY_CHARS,
        description:
          "When any blocking field is non-empty, name the pattern that must not repeat, what to preserve, and the path that already failed.",
      },
    },
  });
};

const failureClassOf = (value: unknown): FailureClass | null =>
  FAILURE_CLASSES.find((failureClass) => failureClass === value) ?? null;

// The live schema is a per-rule object. The array form stays for old fixtures
// and for providers that ignore the new shape.
const issueErrors = (value: unknown): { issues: AnswerIssue[]; errors: string[] } => {
  if (Array.isArray(value)) {
    const issues: AnswerIssue[] = [];
    const errors: string[] =
      value.length > MAX_BLOCKING_ISSUES
        ? [`blockingIssues must have at most ${MAX_BLOCKING_ISSUES} items`]
        : [];
    value.forEach((rawIssue, index) => {
      if (!isRecord(rawIssue)) {
        errors.push(`blockingIssues[${index}] must be an object`);
        return;
      }
      const failureClass = failureClassOf(rawIssue.failureClass);
      const problem = typeof rawIssue.problem === "string" ? rawIssue.problem.trim() : "";
      if (!failureClass) {
        errors.push(`blockingIssues[${index}] has an unknown failure class`);
      }
      if (!problem) {
        errors.push(`blockingIssues[${index}] has no problem`);
      }
      if (failureClass && problem) issues.push({ failureClass, problem });
    });
    return { issues, errors };
  }

  if (!isRecord(value)) return { issues: [], errors: ["blockingIssues must be an object"] };
  const issues: AnswerIssue[] = [];
  const errors: string[] = [];
  for (const failureClass of CRITIC_FAILURE_CLASSES) {
    const rawProblem = value[failureClass];
    if (typeof rawProblem !== "string") {
      errors.push(`blockingIssues.${failureClass} must be a string`);
      continue;
    }
    const problem = rawProblem.trim();
    if (problem) issues.push({ failureClass, problem });
  }
  return { issues, errors };
};

const titleErrors = (title: unknown, askText: string): string[] => {
  if (typeof title !== "string" || !title.trim()) return ["TITLE is missing"];
  if (title.trim().length > TITLE_MAX) {
    return [`TITLE must be at most ${TITLE_MAX} characters`];
  }
  return languageErrors("TITLE", title, askText);
};

const followupErrors = (followups: unknown, isRootAsk: boolean, askText: string): string[] => {
  const [minFollowups, maxFollowups] = followupLimits(isRootAsk);
  const hasCorrectShape =
    Array.isArray(followups) &&
    followups.length >= minFollowups &&
    followups.length <= maxFollowups &&
    followups.every((item) => typeof item === "string" && item.trim());
  if (!hasCorrectShape) return [`FOLLOWUPS must list ${minFollowups}–${maxFollowups} questions`];
  // One message per field: several drifting follow-ups are one problem.
  return languageErrors("A FOLLOWUP", (followups as string[]).join("\n"), askText).slice(0, 1);
};

const minorIssueErrors = (minorIssues: unknown): string[] =>
  !Array.isArray(minorIssues) ||
  minorIssues.length > MAX_MINOR_ISSUES ||
  !minorIssues.every((item) => typeof item === "string")
    ? [`minorIssues must be a list of at most ${MAX_MINOR_ISSUES} strings`]
    : [];

const revisionSummaryErrors = (
  rawSummary: unknown,
  summary: string,
  hasBlockingIssues: boolean,
): string[] => {
  if (typeof rawSummary !== "string") return ["revisionSummary is missing"];
  if (summary.length > MAX_REVISION_SUMMARY_CHARS) {
    return [`revisionSummary must be at most ${MAX_REVISION_SUMMARY_CHARS} characters`];
  }
  if (hasBlockingIssues && !summary) {
    return ["revisionSummary must explain why the card is blocking"];
  }
  return [];
};

// A provider can ignore the schema, so the record is checked here too. The
// blocking list is the verdict: minors never stop a card.
export function parseAnswerReview(
  replyContent: string,
  isRootAsk: boolean,
  askText: string,
): Checked<AnswerReview> {
  const parsedReply = parseJsonReply(replyContent);
  if (!isRecord(parsedReply)) return { errors: ["Review must be a JSON object"] };

  const { issues: blockingIssues, errors: blockingErrors } = issueErrors(
    parsedReply.blockingIssues,
  );
  const revisionSummary =
    typeof parsedReply.revisionSummary === "string" ? parsedReply.revisionSummary.trim() : "";
  const errors = [
    ...blockingErrors,
    ...titleErrors(parsedReply.title, askText),
    ...followupErrors(parsedReply.followups, isRootAsk, askText),
    ...minorIssueErrors(parsedReply.minorIssues),
    ...revisionSummaryErrors(
      parsedReply.revisionSummary,
      revisionSummary,
      blockingIssues.length > 0,
    ),
  ];
  if (errors.length) return { errors };

  return {
    value: {
      title: (parsedReply.title as string).trim(),
      followups: (parsedReply.followups as string[]).map((followup) => followup.trim()),
      // Only blocking issues can stop a card.
      blockingIssues,
      minorIssues: (parsedReply.minorIssues as string[])
        .map((issue) => issue.trim())
        .filter(Boolean),
      revisionSummary,
    },
  };
}
