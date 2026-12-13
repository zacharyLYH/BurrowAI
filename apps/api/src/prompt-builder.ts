// Message ordering, history, and data belong here. Prompt voice belongs in
// ../prompts/*.md, never in this file.
import type { NodeAsset, Origin } from "@burrowai/types";
import {
  answerReviewFormat,
  followupLimits,
  type AnswerIssue,
  type BounceBranch,
  type FailureClass,
} from "./compose.ts";
import { contentText, type ChatContentPart, type ChatMessage, type ToolSpec } from "./llm.ts";
import {
  BOUNCE_REPAIR_PROMPT,
  BOUNCE_RESTART_PROMPT,
  CARD_MODE_CHILD_PROMPT,
  CARD_MODE_ROOT_PROMPT,
  CRITIC_FOLLOWUPS_DRILL_DIRECTIVE,
  CRITIC_FOLLOWUPS_ROOT_DIRECTIVE,
  CRITIC_PROMPT,
  CRITIC_SYSTEM_PROMPT,
  fillPrompt,
  GAP_PROMPT,
  GAP_SYSTEM_PROMPT,
  HARD_REQUIREMENT_DIRECTIVE,
  SYSTEM_PROMPT,
  VOICE_REMINDER_PROMPT,
} from "./prompts.ts";

// How many ancestor turns of a branch a prompt can carry.
export const MAX_ANCESTOR_TURNS = 64;

type PromptAsset = Pick<NodeAsset, "url" | "kind" | "name"> & {
  mime?: string;
  dataBase64?: string;
};

export type PromptNode = {
  origin: Origin;
  markdown: string;
  assets?: PromptAsset[];
};

export type PromptContext = {
  ancestors: PromptNode[];
  current: PromptNode;
  isRoot?: boolean;
};

export type LlmRequest = {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  responseFormat?: Record<string, unknown>;
};

// One asset can be listed twice (an upload re-attached to a turn); the prompt
// says it once.
const uniqueAssetsByUrl = (assets: PromptAsset[] = []) => {
  const seenUrls = new Set<string>();
  return assets.filter((asset) => {
    if (seenUrls.has(asset.url)) return false;
    seenUrls.add(asset.url);
    return true;
  });
};

const attachedAssetBlock = (assets: PromptAsset[] = []) => {
  const assetLines = uniqueAssetsByUrl(assets).map(
    (asset) => `- ${asset.url} · ${asset.kind} · ${asset.name}`,
  );
  return assetLines.length ? `Attached assets:\n${assetLines.join("\n")}` : "";
};

// What was asked, in words. A preset-only card still needs a subject: an empty
// turn leaves the model a request with nothing to answer.
export const askTextOf = (origin: Origin) => {
  const askedQuestion = origin.question.trim();
  if (askedQuestion) return askedQuestion;
  const preset = origin.preset;
  return preset ? `${preset.label}: ${preset.instruction}` : "";
};

// What one node contributes as a user turn: the passage it quoted, its question
// or preset, and any assets it carried. All of it is turn data, not policy.
const nodeTurnText = (node: PromptNode) => {
  const quotedPassage = node.origin.selectedText?.trim();
  const question = node.origin.question.trim();
  const preset = node.origin.preset;
  return [
    quotedPassage ? `Quoted from an earlier card:\n> ${quotedPassage}` : "",
    askTextOf(node.origin),
    question && preset ? `Preset: ${preset.label} — ${preset.instruction}` : "",
    attachedAssetBlock(node.assets),
  ]
    .filter(Boolean)
    .join("\n\n");
};

// Ancestors keep origins as user turns and answers as assistant turns, root→parent.
const ancestorTurns = (ancestors: PromptNode[]): ChatMessage[] =>
  ancestors.slice(-MAX_ANCESTOR_TURNS).flatMap((ancestorNode) => {
    const ancestorAsk = nodeTurnText(ancestorNode);
    return ancestorNode.markdown.trim()
      ? [
          { role: "user" as const, content: ancestorAsk },
          { role: "assistant" as const, content: ancestorNode.markdown.trim() },
        ]
      : [{ role: "user" as const, content: ancestorAsk }];
  });

const attachedImageParts = (assets: PromptAsset[] = []): ChatContentPart[] =>
  uniqueAssetsByUrl(assets).flatMap((asset) => {
    if (asset.kind !== "image" || !asset.dataBase64) return [];
    const imageMime = asset.mime?.startsWith("image/") ? asset.mime : "image/jpeg";
    return [
      {
        type: "image_url" as const,
        image_url: { url: `data:${imageMime};base64,${asset.dataBase64}` },
      },
    ];
  });

// The second repeat is not a nudge problem; it becomes a hard rule on the
// revision tail so the next generation cannot miss it.
export const hardRequirementFor = (failureClasses: FailureClass[]) =>
  failureClasses.length
    ? fillPrompt(HARD_REQUIREMENT_DIRECTIVE, {
        failureClasses: failureClasses.join(", "),
      })
    : "";

// Prompt caching is exact-prefix matching. Keep the system message and the
// completed ancestors byte-stable. A trailing reminder may clash when the turn
// becomes the last ancestor; that is a few tokens, not the start of the prompt.
const systemPromptFor = (context: PromptContext) =>
  [SYSTEM_PROMPT, context.isRoot ? CARD_MODE_ROOT_PROMPT : CARD_MODE_CHILD_PROMPT]
    .filter(Boolean)
    .join("\n\n");

const appendContent = (
  content: ChatMessage["content"],
  text: string,
): ChatMessage["content"] =>
  Array.isArray(content)
    ? [...content, { type: "text" as const, text }]
    : `${content}\n\n${text}`;

export const withVoiceReminder = (content: ChatMessage["content"]) =>
  appendContent(content, VOICE_REMINDER_PROMPT);

// A tool result is the last message after research, so a short user turn
// returns the writer to prose. It is tail-only and never becomes history.
export const withVoiceReminderMessage = (messages: ChatMessage[]): ChatMessage[] => {
  const last = messages.at(-1);
  return last?.role === "user" && contentText(last.content).includes(VOICE_REMINDER_PROMPT)
    ? messages
    : [...messages, { role: "user", content: VOICE_REMINDER_PROMPT }];
};

const currentTurnContent = (
  context: PromptContext,
  includeReminder = true,
): ChatMessage["content"] => {
  const attachedImages = attachedImageParts(context.current.assets);
  const text = nodeTurnText(context.current);
  return attachedImages.length
    ? [
        {
          type: "text" as const,
          text: includeReminder ? `${text}\n\n${VOICE_REMINDER_PROMPT}` : text,
        },
        ...attachedImages,
      ]
    : includeReminder
      ? `${text}\n\n${VOICE_REMINDER_PROMPT}`
      : text;
};

const answerMessagesWithSystem = (context: PromptContext, includeReminder = true) => [
  { role: "system" as const, content: systemPromptFor(context) },
  ...ancestorTurns(context.ancestors),
  { role: "user" as const, content: currentTurnContent(context, includeReminder) },
];

// A per-round rule changes only the final user message, so the system and
// ancestor prefix stays cacheable.
const withTailRule = (messages: ChatMessage[], rule: string): ChatMessage[] => {
  if (!rule) return messages;
  const last = messages.at(-1);
  if (last?.role !== "user") return messages;
  return [
    ...messages.slice(0, -1),
    { ...last, content: appendContent(last.content, rule) },
  ];
};

const requestWithTools = (messages: ChatMessage[], tools?: ToolSpec[]): LlmRequest => ({
  messages,
  ...(tools?.length ? { tools } : {}),
});

// The generator is free-form on purpose: a response schema disables tools.
export function buildAnswerRequest(options: {
  context: PromptContext;
  tools?: ToolSpec[];
  hardRequirement?: string;
}): LlmRequest {
  const { context, tools, hardRequirement = "" } = options;
  return requestWithTools(
    withTailRule(answerMessagesWithSystem(context), hardRequirement),
    tools,
  );
}

export function buildBounceRequest(options: {
  context: PromptContext;
  draftBody: string;
  issues: AnswerIssue[];
  branch: BounceBranch;
  tools?: ToolSpec[];
  hardRequirement?: string;
  revisionSummary?: string;
}): LlmRequest {
  const {
    context,
    draftBody,
    issues,
    branch,
    tools,
    hardRequirement = "",
    revisionSummary = "",
  } = options;
  const issueList = issues
    .map((issue) => `- [${issue.failureClass}] ${issue.problem}`)
    .join("\n");
  const summary = revisionSummary.trim() || "None.";
  const draft = draftBody.trim();
  const repairing = branch === "repair" && Boolean(draft);
  // The base turn stays clean. The revision, any hard rule, and the reminder
  // land on the last user message, so the system and ancestors are unchanged.
  const revisionMessage = [
    fillPrompt(repairing ? BOUNCE_REPAIR_PROMPT : BOUNCE_RESTART_PROMPT, {
      issues: issueList,
      summary,
    }),
    hardRequirement,
  ]
    .filter(Boolean)
    .join("\n\n");
  const messages = answerMessagesWithSystem(context, false);
  if (repairing) {
    return requestWithTools(
      [
        ...messages,
        { role: "assistant", content: draft },
        { role: "user", content: withVoiceReminder(revisionMessage) },
      ],
      tools,
    );
  }
  // A restart drops the draft, so the revision rides on the current user turn
  // instead of becoming a second user message in a row.
  const currentMessage = messages.at(-1)!;
  return requestWithTools(
    [
      ...messages.slice(0, -1),
      {
        role: "user",
        content: withVoiceReminder(appendContent(currentMessage.content, revisionMessage)),
      },
    ],
    tools,
  );
}

export function buildReviewRequest(options: {
  context: PromptContext;
  body: string;
}): LlmRequest {
  const { context, body } = options;
  const isRootAsk = Boolean(context.isRoot);
  const [minFollowups, maxFollowups] = followupLimits(isRootAsk);
  const followupRule = fillPrompt(
    isRootAsk ? CRITIC_FOLLOWUPS_ROOT_DIRECTIVE : CRITIC_FOLLOWUPS_DRILL_DIRECTIVE,
    { min: String(minFollowups), max: String(maxFollowups) },
  );
  return {
    messages: [
      {
        role: "system",
        content: fillPrompt(CRITIC_SYSTEM_PROMPT, { followupRule }),
      },
      {
        role: "user",
        content: fillPrompt(CRITIC_PROMPT, {
          question: askTextOf(context.current.origin),
          body: body.trim(),
        }),
      },
    ],
    responseFormat: answerReviewFormat(isRootAsk),
  };
}

export function buildGapRequest(options: {
  question: string;
  answer: string;
  prediction: string;
}): LlmRequest {
  return {
    messages: [
      { role: "system", content: GAP_SYSTEM_PROMPT },
      {
        role: "user",
        content: fillPrompt(GAP_PROMPT, {
          question: options.question,
          answer: options.answer,
          prediction: options.prediction,
        }),
      },
    ],
  };
}
