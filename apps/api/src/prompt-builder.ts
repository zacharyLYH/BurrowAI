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
import type { ChatContentPart, ChatMessage, ToolSpec } from "./llm.ts";
import {
  BOUNCE_REPAIR_PROMPT,
  BOUNCE_RESTART_PROMPT,
  CRITIC_FOLLOWUPS_DRILL_DIRECTIVE,
  CRITIC_FOLLOWUPS_ROOT_DIRECTIVE,
  CRITIC_PROMPT,
  CRITIC_SYSTEM_PROMPT,
  fillPrompt,
  GAP_PROMPT,
  GAP_SYSTEM_PROMPT,
  HARD_REQUIREMENT_DIRECTIVE,
  PASSAGE_DIRECTIVE,
  PRESET_DIRECTIVE,
  ROOT_DIRECTIVE,
  SYSTEM_PROMPT,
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
// and any assets it carried.
const nodeTurnText = (node: PromptNode) => {
  const quotedPassage = node.origin.selectedText?.trim();
  return [
    quotedPassage ? `> ${quotedPassage}` : "",
    askTextOf(node.origin),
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

// The second repeat is not a nudge problem; it becomes a hard rule in the
// system prompt so the next generation cannot miss it.
export const hardRequirementFor = (failureClasses: FailureClass[]) =>
  failureClasses.length
    ? fillPrompt(HARD_REQUIREMENT_DIRECTIVE, {
        failureClasses: failureClasses.join(", "),
      })
    : "";

const systemPromptFor = (context: PromptContext, hardRequirement = "") => {
  const { origin } = context.current;
  const quotedPassage = Boolean(origin.selectedText?.trim());
  const preset = origin.preset;
  return [
    SYSTEM_PROMPT,
    preset
      ? fillPrompt(PRESET_DIRECTIVE, {
          label: preset.label,
          instruction: preset.instruction,
        })
      : "",
    quotedPassage ? PASSAGE_DIRECTIVE : "",
    context.isRoot ? ROOT_DIRECTIVE : "",
    hardRequirement,
  ]
    .filter(Boolean)
    .join("\n\n");
};

const currentTurnContent = (context: PromptContext): ChatMessage["content"] => {
  const attachedImages = attachedImageParts(context.current.assets);
  return attachedImages.length
    ? [{ type: "text" as const, text: nodeTurnText(context.current) }, ...attachedImages]
    : nodeTurnText(context.current);
};

const answerMessagesWithSystem = (context: PromptContext, hardRequirement: string) => [
  { role: "system" as const, content: systemPromptFor(context, hardRequirement) },
  ...ancestorTurns(context.ancestors),
  { role: "user" as const, content: currentTurnContent(context) },
];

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
  return requestWithTools(answerMessagesWithSystem(context, hardRequirement), tools);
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
  const revisionMessage =
    branch === "repair" && draftBody.trim()
      ? fillPrompt(BOUNCE_REPAIR_PROMPT, {
          draft: draftBody.trim(),
          issues: issueList,
          summary,
        })
      : fillPrompt(BOUNCE_RESTART_PROMPT, { issues: issueList, summary });
  return requestWithTools(
    [...answerMessagesWithSystem(context, hardRequirement), { role: "user", content: revisionMessage }],
    tools,
  );
}

export function buildReviewRequest(options: {
  context: PromptContext;
  body: string;
  evidenceUrls: string[];
}): LlmRequest {
  const { context, body, evidenceUrls } = options;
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
        content: [
          fillPrompt(CRITIC_SYSTEM_PROMPT, { followupRule }),
          isRootAsk ? ROOT_DIRECTIVE : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      {
        role: "user",
        content: fillPrompt(CRITIC_PROMPT, {
          question: askTextOf(context.current.origin),
          evidenceUrls: evidenceUrls.join("\n") || "none",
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
