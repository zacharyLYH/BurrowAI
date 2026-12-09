import { expect, test } from "@playwright/test";
import { contentText } from "../apps/api/src/llm.ts";
import {
  buildAnswerRequest,
  buildBounceRequest,
  buildGapRequest,
  buildReviewRequest,
  MAX_ANCESTOR_TURNS,
  type PromptContext,
  type PromptNode,
} from "../apps/api/src/prompt-builder.ts";
import { PASSAGE_DIRECTIVE, ROOT_DIRECTIVE, SYSTEM_PROMPT } from "../apps/api/src/prompts.ts";

const promptNode = (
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

const contextOf = (current: PromptNode, ancestors: PromptNode[] = [], isRoot?: boolean) =>
  ({ ancestors, current, ...(isRoot ? { isRoot } : {}) }) satisfies PromptContext;

test("the first turn carries the root directive and asks for body-only prose", () => {
  const request = buildAnswerRequest({
    context: contextOf(promptNode("What is congestion control?", ""), [], true),
  });

  expect(request.messages.map((message) => message.role)).toEqual(["system", "user"]);
  const system = request.messages[0].content as string;
  expect(system.startsWith(SYSTEM_PROMPT)).toBe(true);
  expect(system).toContain(ROOT_DIRECTIVE);
  expect(system).not.toContain(PASSAGE_DIRECTIVE);
  expect(request.messages[1].content).toBe("What is congestion control?");
  // A response schema disables tools, so the generator is free-form.
  expect(request.responseFormat).toBeUndefined();
});

test("ancestors are grouped root first, each with its own asset list", () => {
  const rootAsset = { url: "https://x.example/root.png", kind: "image" as const, name: "root.png" };
  const childAsset = { url: "https://x.example/child.png", kind: "pdf" as const, name: "child.pdf" };
  const sibling = { url: "https://x.example/sibling.png", kind: "image" as const, name: "sibling.png" };

  const request = buildAnswerRequest({
    context: contextOf(promptNode("current question", "", [sibling]), [
      promptNode("root question", "root answer", [rootAsset]),
      promptNode("child question", "child answer", [childAsset]),
    ]),
  });

  expect(request.messages.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(request.messages[1].content).toContain("root question");
  expect(request.messages[1].content).toContain(rootAsset.url);
  expect(request.messages[1].content).not.toContain(childAsset.url);
  expect(request.messages[2].content).toBe("root answer");
  expect(request.messages[3].content).toContain("child question");
  expect(request.messages[3].content).toContain(childAsset.url);
  expect(request.messages[3].content).not.toContain(rootAsset.url);
  expect(request.messages[4].content).toBe("child answer");
  expect(request.messages[5].content).toContain("current question");
  expect(request.messages[5].content).toContain(sibling.url);
});

test("only the current node carries image bytes, as multimodal parts", () => {
  const base64 = "aGVsbG8taW1hZ2U=";
  const request = buildAnswerRequest({
    context: contextOf(
      promptNode("look at this", "", [
        {
          url: "/api/nodes/n/assets/a.png",
          kind: "image",
          name: "a.png",
          mime: "image/png",
          dataBase64: base64,
        },
      ]),
      [
        promptNode("older", "answer", [
          {
            url: "https://x.example/old.png",
            kind: "image",
            name: "old.png",
            dataBase64: base64,
          },
        ]),
      ],
    ),
  });

  const current = request.messages.at(-1)!;
  expect(Array.isArray(current.content)).toBe(true);
  const parts = current.content as { type: string; text?: string; image_url?: { url: string } }[];
  expect(parts[0].type).toBe("text");
  expect(parts[0].text).toContain("look at this");
  expect(
    parts.some((part) => part.type === "image_url" && part.image_url?.url.includes(base64)),
  ).toBe(true);

  expect(
    request.messages.slice(0, -1).map((message) => contentText(message.content)).join("\n"),
  ).not.toContain(base64);
});

test("the same asset URL is used once per node", () => {
  const asset = { url: "https://x.example/same.png", kind: "image" as const, name: "same.png" };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("two", "", [asset, { ...asset, name: "copy.png" }]), [
      promptNode("one", "answer", [asset, asset]),
    ]),
  });

  expect((request.messages[1].content as string).match(/https:\/\/x\.example\/same\.png/g)).toHaveLength(1);
  expect((request.messages.at(-1)!.content as string).match(/https:\/\/x\.example\/same\.png/g)).toHaveLength(1);
});

test("history keeps the nearest ancestors when the branch exceeds the depth cap", () => {
  const ancestors = Array.from({ length: MAX_ANCESTOR_TURNS + 6 }, (_, index) =>
    promptNode(`question ${index}`, `answer ${index}`),
  );

  const request = buildAnswerRequest({
    context: contextOf(promptNode("latest", ""), ancestors),
  });

  expect(request.messages).toHaveLength(1 + MAX_ANCESTOR_TURNS * 2 + 1);
  expect(request.messages[1].content).toContain("question 6");
  expect(request.messages[1].content).not.toContain("question 0");
  expect(request.messages.at(-1)!.content).toBe("latest");
});

test("a passage turn adds the directive and a blockquote", () => {
  const passage = "the quoted phrase";
  const preset = { label: "Go deeper", instruction: "Expand the mechanism step by step." };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("Why this part?", "", [], passage, preset)),
  });

  const system = request.messages[0].content as string;
  expect(system).toContain(PASSAGE_DIRECTIVE);
  expect(system).not.toContain(ROOT_DIRECTIVE);
  expect(system.indexOf(PASSAGE_DIRECTIVE)).toBeGreaterThan(system.indexOf(SYSTEM_PROMPT));
  expect(system.indexOf(preset.instruction)).toBeLessThan(system.indexOf(PASSAGE_DIRECTIVE));
  expect(request.messages.at(-1)!.content).toContain(`> ${passage}`);
  expect(request.messages.at(-1)!.content).toContain("Why this part?");
});

test("a preset-only ask still sends a turn with a subject", () => {
  const preset = { label: "Example", instruction: "Give one concrete worked example." };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("", "", [], undefined, preset), [
      promptNode("What is a deadlock?", "Two threads wait on each other."),
    ]),
  });

  expect(contentText(request.messages.at(-1)!.content)).toBe(
    "Example: Give one concrete worked example.",
  );
});

test("a drill keeps the shared prompt and never gets the root directive", () => {
  const request = buildAnswerRequest({
    context: contextOf(promptNode("Why double per RTT?", ""), [
      promptNode("root", "root answer"),
    ]),
  });

  const system = request.messages[0].content as string;
  expect(system).toBe(SYSTEM_PROMPT);
  expect(system).not.toContain(ROOT_DIRECTIVE);
  expect(system).not.toContain(PASSAGE_DIRECTIVE);
});

test("the transcript stays clean: building never rewrites markdown", () => {
  const current = promptNode("attach", "stored answer", [
    {
      url: "/api/nodes/n/assets/a.png",
      kind: "image",
      name: "a.png",
      mime: "image/png",
      dataBase64: "c2VjcmV0",
    },
  ]);
  const before = JSON.stringify(current);

  buildAnswerRequest({
    context: contextOf(current, [promptNode("root", "root answer")]),
  });

  expect(JSON.stringify(current)).toBe(before);
  expect(current.markdown).toBe("stored answer");
});

test("a repair bounce keeps the draft and a restart bounce drops it", () => {
  const context = contextOf(promptNode("Why double per RTT?", ""));
  const repair = buildBounceRequest({
    context,
    draftBody: "Draft body.",
    issues: [{ failureClass: "format", problem: "Unclosed code fence" }],
    branch: "repair",
  });
  const repairPrompt = contentText(repair.messages.at(-1)!.content);
  expect(repairPrompt).toContain("Draft body.");
  expect(repairPrompt).toContain("[format] Unclosed code fence");
  expect(repairPrompt).toContain("fix every blocking issue");

  const restart = buildBounceRequest({
    context,
    draftBody: "Bad draft.",
    issues: [{ failureClass: "language", problem: "Written in Russian" }],
    branch: "restart",
  });
  const restartPrompt = contentText(restart.messages.at(-1)!.content);
  expect(restartPrompt).not.toContain("Bad draft.");
  expect(restartPrompt).toContain("[language] Written in Russian");
  expect(restartPrompt).toContain("Start over");
});

test("the critic is structured, root-aware, and owns the header", () => {
  const request = buildReviewRequest({
    context: contextOf(promptNode("What is congestion control?", ""), [], true),
    body: "Grow by one segment per RTT, halve on loss.",
    evidenceUrls: ["https://a.example/one"],
  });

  expect(request.messages.map((message) => message.role)).toEqual(["system", "user"]);
  const system = contentText(request.messages[0].content);
  expect(system).toContain("## Card critic");
  expect(system).toContain(ROOT_DIRECTIVE);
  expect(system).toContain("3–5 follow-ups");
  const user = contentText(request.messages[1].content);
  expect(user).toContain("What is congestion control?");
  expect(user).toContain("Grow by one segment per RTT, halve on loss.");
  expect(user).toContain("https://a.example/one");
  expect(request.responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "answer_review_root" },
  });
});

test("the gap turn is one system message plus one user message", () => {
  const gap = buildGapRequest({
    question: "Q",
    answer: "A",
    prediction: "P",
  });
  expect(gap.messages.map((message) => message.role)).toEqual(["system", "user"]);
  expect(contentText(gap.messages[0].content)).toMatch(/learn/i);
  expect(contentText(gap.messages[1].content)).toContain("Q");
  expect(contentText(gap.messages[1].content)).toContain("A");
  expect(contentText(gap.messages[1].content)).toContain("P");
});
