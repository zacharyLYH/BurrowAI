import { expect, test } from "@playwright/test";
import { contentText } from "../apps/api/src/llm.ts";
import {
  buildRequest,
  MAX_HISTORY_DEPTH,
  type PromptNode,
  type PromptRequest,
} from "../apps/api/src/prompt.ts";
import { PASSAGE_DIRECTIVE, ROOT_DIRECTIVE, SYSTEM_PROMPT } from "../apps/api/src/prompts.ts";

const buildPrompt = (request: PromptRequest) => buildRequest(request).messages;

const node = (
  question: string,
  markdown: string,
  assets: PromptNode["assets"] = [],
  selectedText?: string,
  preset?: PromptNode["origin"]["preset"],
): PromptNode => ({
  origin: {
    question,
    ...(selectedText ? { selectedText } : {}),
    ...(preset ? { preset } : {}),
  },
  markdown,
  assets,
});

test("the first turn carries the root directive and nothing it should not", () => {
  const prompt = buildPrompt({
    ancestors: [],
    current: node("What is congestion control?", ""),
    isRoot: true,
  });

  expect(prompt.map((message) => message.role)).toEqual(["system", "user"]);
  const system = prompt[0].content as string;
  expect(system.startsWith(SYSTEM_PROMPT)).toBe(true);
  expect(system).toContain(ROOT_DIRECTIVE);
  expect(system).not.toContain(PASSAGE_DIRECTIVE);
  expect(prompt[1].content).toBe("What is congestion control?");
});

test("ancestors are grouped root first, each with its own asset list", () => {
  const rootAsset = { url: "https://x.example/root.png", kind: "image" as const, name: "root.png" };
  const childAsset = { url: "https://x.example/child.png", kind: "pdf" as const, name: "child.pdf" };
  const sibling = { url: "https://x.example/sibling.png", kind: "image" as const, name: "sibling.png" };

  const prompt = buildPrompt({
    ancestors: [
      node("root question", "root answer", [rootAsset]),
      node("child question", "child answer", [childAsset]),
    ],
    current: node("current question", "", [sibling]),
  });

  expect(prompt.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(prompt[1].content).toContain("root question");
  expect(prompt[1].content).toContain(rootAsset.url);
  expect(prompt[1].content).not.toContain(childAsset.url);
  expect(prompt[2].content).toBe("root answer");
  expect(prompt[3].content).toContain("child question");
  expect(prompt[3].content).toContain(childAsset.url);
  expect(prompt[3].content).not.toContain(rootAsset.url);
  expect(prompt[4].content).toBe("child answer");
  expect(prompt[5].content).toContain("current question");
  expect(prompt[5].content).toContain(sibling.url);
});

test("only the current node carries image bytes, as multimodal parts", () => {
  const base64 = "aGVsbG8taW1hZ2U=";
  const prompt = buildPrompt({
    ancestors: [node("older", "answer", [
      { url: "https://x.example/old.png", kind: "image", name: "old.png", dataBase64: base64 },
    ])],
    current: node("look at this", "", [
      { url: "/api/nodes/n/assets/a.png", kind: "image", name: "a.png", mime: "image/png", dataBase64: base64 },
    ]),
  });

  const current = prompt.at(-1)!;
  expect(Array.isArray(current.content)).toBe(true);
  const parts = current.content as { type: string; text?: string; image_url?: { url: string } }[];
  expect(parts[0].type).toBe("text");
  expect(parts[0].text).toContain("look at this");
  expect(parts.some((part) => part.type === "image_url" && part.image_url?.url.includes(base64))).toBe(true);

  expect(prompt.slice(0, -1).map((message) => contentText(message.content)).join("\n")).not.toContain(
    base64,
  );
});

test("the same asset URL is used once per node", () => {
  const asset = { url: "https://x.example/same.png", kind: "image" as const, name: "same.png" };
  const prompt = buildPrompt({
    ancestors: [node("one", "answer", [asset, asset])],
    current: node("two", "", [asset, { ...asset, name: "copy.png" }]),
  });

  expect((prompt[1].content as string).match(/https:\/\/x\.example\/same\.png/g)).toHaveLength(1);
  expect((prompt.at(-1)!.content as string).match(/https:\/\/x\.example\/same\.png/g)).toHaveLength(1);
});

test("history keeps the nearest ancestors when the branch exceeds the depth cap", () => {
  const ancestors = Array.from({ length: MAX_HISTORY_DEPTH + 6 }, (_, index) =>
    node(`question ${index}`, `answer ${index}`),
  );

  const prompt = buildPrompt({ ancestors, current: node("latest", "") });

  expect(prompt).toHaveLength(1 + MAX_HISTORY_DEPTH * 2 + 1);
  expect(prompt[1].content).toContain("question 6");
  expect(prompt[1].content).not.toContain("question 0");
  expect(prompt.at(-1)!.content).toBe("latest");
});

test("a passage turn adds the directive and a blockquote", () => {
  const passage = "the quoted phrase";
  const preset = { label: "Go deeper", instruction: "Expand the mechanism step by step." };
  const prompt = buildPrompt({
    ancestors: [],
    current: node("Why this part?", "", [], passage, preset),
  });

  const system = prompt[0].content as string;
  expect(system).toContain(PASSAGE_DIRECTIVE);
  expect(system).not.toContain(ROOT_DIRECTIVE);
  expect(system.indexOf(PASSAGE_DIRECTIVE)).toBeGreaterThan(system.indexOf(SYSTEM_PROMPT));
  expect(system.indexOf(preset.instruction)).toBeLessThan(system.indexOf(PASSAGE_DIRECTIVE));
  expect(prompt.at(-1)!.content).toContain(`> ${passage}`);
  expect(prompt.at(-1)!.content).toContain("Why this part?");
});

test("a drill keeps the shared prompt and never gets the root directive", () => {
  const drill = buildPrompt({
    ancestors: [node("root", "root answer")],
    current: node("Why double per RTT?", ""),
  });

  const system = drill[0].content as string;
  expect(system).toBe(SYSTEM_PROMPT);
  expect(system).not.toContain(ROOT_DIRECTIVE);
  expect(system).not.toContain(PASSAGE_DIRECTIVE);
});

test("the transcript stays clean: building never rewrites markdown", () => {
  const current = node("attach", "stored answer", [
    { url: "/api/nodes/n/assets/a.png", kind: "image", name: "a.png", mime: "image/png", dataBase64: "c2VjcmV0" },
  ]);
  const before = JSON.stringify(current);

  buildPrompt({ ancestors: [node("root", "root answer")], current });

  expect(JSON.stringify(current)).toBe(before);
  expect(current.markdown).toBe("stored answer");
});

test("one request builder owns answer tools, repair and gap shapes", () => {
  const context = { ancestors: [], current: node("Q", "") };
  const tool = {
    type: "function" as const,
    function: { name: "web_search", description: "Search", parameters: { type: "object" } },
  };

  expect(buildRequest({ ...context, tools: [tool] }).tools).toEqual([tool]);

  const repair = buildRequest({
    kind: "repair",
    context,
    answer: "Draft",
    errors: ["FOLLOWUPS is missing"],
  });
  expect(repair.messages.map((message) => message.role)).toEqual(["system", "user"]);
  // Repair fixes the reply; generation directives would only confuse it.
  expect(contentText(repair.messages[0].content)).toBe(SYSTEM_PROMPT);
  expect(contentText(repair.messages[1].content)).toContain("Draft");
  expect(contentText(repair.messages[1].content)).toContain("FOLLOWUPS is missing");

  const gap = buildRequest({
    kind: "gap",
    question: "Q",
    answer: "A",
    prediction: "P",
  });
  expect(gap.messages.map((message) => message.role)).toEqual(["system", "user"]);
  // The gap turn exists to let the contrast teach, not to restate the answer.
  expect(contentText(gap.messages[0].content)).toMatch(/learn/i);
  expect(contentText(gap.messages[1].content)).toContain("Q");
  expect(contentText(gap.messages[1].content)).toContain("A");
  expect(contentText(gap.messages[1].content)).toContain("P");

  const align = buildRequest({ kind: "align", context, body: "Draft body." });
  expect(align.messages.map((message) => message.role)).toEqual(["system", "user"]);
  // The delivery pass never asks for a header or follow-ups.
  expect(contentText(align.messages[0].content)).not.toContain("TITLE");
  expect(contentText(align.messages[1].content)).toContain("Draft body.");
});
