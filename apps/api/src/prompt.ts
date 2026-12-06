import type { NodeAsset, Origin } from "@burrowai/types";
import type { ChatContentPart, ChatMessage, ToolSpec } from "./llm.ts";
import {
  ALIGN_PROMPT,
  ALIGN_SYSTEM_PROMPT,
  GAP_PROMPT,
  GAP_SYSTEM_PROMPT,
  PASSAGE_DIRECTIVE,
  REPAIR_PROMPT,
  ROOT_DIRECTIVE,
  SYSTEM_PROMPT,
} from "./prompts.ts";

export const MAX_HISTORY_DEPTH = 64;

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

export type PromptRequest =
  | ({ kind?: "answer"; tools?: ToolSpec[] } & PromptContext)
  | { kind: "repair"; context: PromptContext; answer: string; errors: string[] }
  | { kind: "gap"; question: string; answer: string; prediction: string }
  | { kind: "align"; context: PromptContext; body: string };

export type LlmRequest = { messages: ChatMessage[]; tools?: ToolSpec[] };

const uniqueAssets = (assets: PromptAsset[] = []) => {
  const seen = new Set<string>();
  return assets.filter((asset) => {
    if (seen.has(asset.url)) return false;
    seen.add(asset.url);
    return true;
  });
};

const assetBlock = (assets: PromptAsset[] = []) => {
  const lines = uniqueAssets(assets).map((asset) => `- ${asset.url} · ${asset.kind} · ${asset.name}`);
  return lines.length ? `Attached assets:\n${lines.join("\n")}` : "";
};

const turnText = (node: PromptNode) => {
  const quoted = node.origin.selectedText?.trim();
  return [quoted ? `> ${quoted}` : "", node.origin.question.trim(), assetBlock(node.assets)]
    .filter(Boolean)
    .join("\n\n");
};

// Ancestors keep origins as user turns and answers as assistant turns, root→parent.
const history = (ancestors: PromptNode[]): ChatMessage[] =>
  ancestors.slice(-MAX_HISTORY_DEPTH).flatMap((node) => {
    const turnMessageText = turnText(node);
    return node.markdown.trim()
      ? [
          { role: "user" as const, content: turnMessageText },
          { role: "assistant" as const, content: node.markdown.trim() },
        ]
      : [{ role: "user" as const, content: turnMessageText }];
  });

const imageParts = (assets: PromptAsset[] = []): ChatContentPart[] =>
  uniqueAssets(assets).flatMap((asset) => {
    if (asset.kind !== "image" || !asset.dataBase64) return [];
    const mime = asset.mime?.startsWith("image/") ? asset.mime : "image/jpeg";
    return [
      {
        type: "image_url" as const,
        image_url: { url: `data:${mime};base64,${asset.dataBase64}` },
      },
    ];
  });

const systemFor = (context: PromptContext) => {
  const { origin } = context.current;
  const passage = Boolean(origin.selectedText?.trim());
  const preset = origin.preset;
  return [
    SYSTEM_PROMPT,
    preset ? `<preset>\nApply this preset to the answer: ${preset.label} — ${preset.instruction}\n</preset>` : "",
    passage ? `<passage>\n${PASSAGE_DIRECTIVE}\n</passage>` : "",
    context.isRoot ? `<root>\n${ROOT_DIRECTIVE}\n</root>` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

// One decision tree for every turn: answer, repair and gap all end here.
export function buildRequest(request: PromptRequest): LlmRequest {
  if (request.kind === "repair") {
    return {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: REPAIR_PROMPT.replace("{{response}}", request.answer).replace(
            "{{errors}}",
            request.errors.join("\n"),
          ),
        },
      ],
    };
  }

  if (request.kind === "align") {
    const { origin } = request.context.current;
    const question =
      origin.question.trim() || origin.selectedText?.trim() || origin.preset?.label || "";
    return {
      messages: [
        { role: "system", content: ALIGN_SYSTEM_PROMPT },
        {
          role: "user",
          content: ALIGN_PROMPT.replaceAll("{{question}}", () => question).replaceAll(
            "{{body}}",
            () => request.body,
          ),
        },
      ],
    };
  }

  if (request.kind === "gap") {
    return {
      messages: [
        { role: "system", content: GAP_SYSTEM_PROMPT },
        {
          role: "user",
          content: GAP_PROMPT.replaceAll("{{question}}", () => request.question)
            .replaceAll("{{answer}}", () => request.answer)
            .replaceAll("{{prediction}}", () => request.prediction),
        },
      ],
    };
  }

  const images = imageParts(request.current.assets);
  const content: ChatMessage["content"] = images.length
    ? [{ type: "text" as const, text: turnText(request.current) }, ...images]
    : turnText(request.current);

  return {
    messages: [
      { role: "system", content: systemFor(request) },
      ...history(request.ancestors),
      { role: "user", content },
    ],
    ...(request.tools?.length ? { tools: request.tools } : {}),
  };
}
