import { TITLE_MAX } from "@burrowai/types";
import { jsonSchemaFormat, parseJsonReply, type Checked } from "./llm.ts";
import { languageErrors } from "./language.ts";
import { isRecord } from "./text.ts";

// A failure class drives both routing (repair vs restart) and escalation
// (the same class failing twice means the draft needs reset or a hard rule).
export const FAILURE_CLASSES = [
  "language",
  "substance",
  "off-topic",
  "grounding",
  "format",
  "links",
  "style",
  "meta",
] as const;

export type FailureClass = (typeof FAILURE_CLASSES)[number];

export type AnswerIssue = {
  failureClass: FailureClass;
  problem: string;
};

// Identity failures are about what the card is, not how it reads. They need a
// fresh generation; everything else can repair the draft it already has.
const IDENTITY_FAILURE_CLASSES = new Set<FailureClass>(["language", "substance", "off-topic"]);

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

export const answerReviewFormat = (isRootAsk: boolean) => {
  const [minFollowups, maxFollowups] = followupLimits(isRootAsk);
  return jsonSchemaFormat(isRootAsk ? "answer_review_root" : "answer_review_child", {
    type: "object",
    additionalProperties: false,
    required: ["title", "followups", "blockingIssues", "minorIssues", "revisionSummary"],
    properties: {
      title: { type: "string", minLength: 1, maxLength: TITLE_MAX },
      followups: {
        type: "array",
        minItems: minFollowups,
        maxItems: maxFollowups,
        items: { type: "string", minLength: 1 },
      },
      blockingIssues: {
        type: "array",
        maxItems: MAX_BLOCKING_ISSUES,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["failureClass", "problem"],
          properties: {
            failureClass: { type: "string", enum: [...FAILURE_CLASSES] },
            problem: { type: "string", minLength: 1 },
          },
        },
      },
      minorIssues: {
        type: "array",
        maxItems: MAX_MINOR_ISSUES,
        items: { type: "string" },
      },
      revisionSummary: { type: "string", maxLength: MAX_REVISION_SUMMARY_CHARS },
    },
  });
};

const failureClassOf = (value: unknown): FailureClass | null =>
  FAILURE_CLASSES.find((failureClass) => failureClass === value) ?? null;

const issueErrors = (value: unknown): { issues: AnswerIssue[]; errors: string[] } => {
  if (!Array.isArray(value)) return { issues: [], errors: ["blockingIssues must be an array"] };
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

  const errors: string[] = [];
  const { title, followups, minorIssues } = parsedReply;
  const { issues: blockingIssues, errors: blockingErrors } = issueErrors(
    parsedReply.blockingIssues,
  );
  errors.push(...blockingErrors);

  if (typeof title !== "string" || !title.trim()) errors.push("TITLE is missing");
  else if (title.trim().length > TITLE_MAX) {
    errors.push(`TITLE must be at most ${TITLE_MAX} characters`);
  } else errors.push(...languageErrors("TITLE", title, askText));

  const [minFollowups, maxFollowups] = followupLimits(isRootAsk);
  if (
    !Array.isArray(followups) ||
    followups.length < minFollowups ||
    followups.length > maxFollowups ||
    !followups.every((item) => typeof item === "string" && item.trim())
  ) {
    errors.push(`FOLLOWUPS must list ${minFollowups}–${maxFollowups} questions`);
  } else {
    // One message per field: several drifting follow-ups are one problem.
    errors.push(
      ...languageErrors("A FOLLOWUP", (followups as string[]).join("\n"), askText).slice(0, 1),
    );
  }

  if (
    !Array.isArray(minorIssues) ||
    minorIssues.length > MAX_MINOR_ISSUES ||
    !minorIssues.every((item) => typeof item === "string")
  ) {
    errors.push(`minorIssues must be a list of at most ${MAX_MINOR_ISSUES} strings`);
  }

  const revisionSummary =
    typeof parsedReply.revisionSummary === "string" ? parsedReply.revisionSummary.trim() : "";
  if (typeof parsedReply.revisionSummary !== "string") {
    errors.push("revisionSummary is missing");
  } else if (revisionSummary.length > MAX_REVISION_SUMMARY_CHARS) {
    errors.push(`revisionSummary must be at most ${MAX_REVISION_SUMMARY_CHARS} characters`);
  } else if (blockingIssues.length && !revisionSummary) {
    errors.push("revisionSummary must explain why the card is blocking");
  }

  if (errors.length) return { errors };

  return {
    value: {
      title: (title as string).trim(),
      followups: (followups as string[]).map((followup) => followup.trim()),
      // Only blocking issues can stop a card.
      blockingIssues,
      minorIssues: (minorIssues as string[]).map((issue) => issue.trim()).filter(Boolean),
      revisionSummary,
    },
  };
}
