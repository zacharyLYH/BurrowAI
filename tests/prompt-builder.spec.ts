import { expect, test } from "@playwright/test";
import {
  buildAnswerRequest,
  buildBounceRequest,
  buildGapRequest,
  buildReviewRequest,
  MAX_ANCESTOR_TURNS,
  type PromptContext,
  type PromptNode,
} from "../apps/api/src/prompt-builder.ts";
import { contentText } from "../apps/api/src/llm.ts";
import {
  CARD_MODE_CHILD_PROMPT,
  CARD_MODE_ROOT_PROMPT,
  CRITIC_FOLLOWUPS_ROOT_DIRECTIVE,
  CRITIC_SYSTEM_PROMPT,
  GAP_PROMPT,
  GAP_SYSTEM_PROMPT,
  fillPrompt,
  SYSTEM_PROMPT,
  VOICE_REMINDER_PROMPT,
} from "../apps/api/src/prompts.ts";

// The final messages, written out. Keep these literal: the point of this spec
// is to read the whole prompt in one place, not to infer it from fragments.
const childSystem = `${SYSTEM_PROMPT}\n\n${CARD_MODE_CHILD_PROMPT}`;
const rootSystem = `${SYSTEM_PROMPT}\n\n${CARD_MODE_ROOT_PROMPT}`;
const ask = (text: string) => `${text}\n\n${VOICE_REMINDER_PROMPT}`;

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

test("the card mode owns the word ceiling", () => {
  expect(CARD_MODE_CHILD_PROMPT).toContain("Stay under 250 words.");
  expect(CARD_MODE_ROOT_PROMPT).toContain("Stay under 250 words.");
  expect(SYSTEM_PROMPT).not.toContain("250 words");
});

test("a child prompt keeps the system and completed ancestors as an exact prefix", () => {
  const root = promptNode("root question", "");
  const parent = promptNode("parent question", "");
  const parentRequest = buildAnswerRequest({
    context: contextOf(parent, [root]),
  });
  const childRequest = buildAnswerRequest({
    context: contextOf(promptNode("child question", ""), [
      root,
      { ...parent, markdown: "parent answer" },
    ]),
  });

  // Everything before the last parent turn is byte-identical. The parent's
  // trailing reminder may be the only seam; that is a few tokens, not the start.
  expect(childRequest.messages.slice(0, parentRequest.messages.length - 1)).toEqual(
    parentRequest.messages.slice(0, -1),
  );
  const parentAsk = contentText(parentRequest.messages.at(-1)!.content);
  const ancestorAsk = contentText(
    childRequest.messages[parentRequest.messages.length - 1]!.content,
  );
  expect(parentAsk.startsWith(ancestorAsk)).toBe(true);
});

test("the reader question is not always the Wait shape", () => {
  expect(SYSTEM_PROMPT).toContain("How can adding more sound make a room quieter?");
  expect(SYSTEM_PROMPT).toContain("force every card into the");
});

test("the prompt asks for affirmative framing with actor-first corrections", () => {
  expect(SYSTEM_PROMPT).toContain("Say what is true.");
  expect(SYSTEM_PROMPT).toContain("The electrons do not bite. The field does.");
  expect(SYSTEM_PROMPT).toContain('A trailing "not X" gives the');
  expect(VOICE_REMINDER_PROMPT).toContain("Say what is true.");
  expect(VOICE_REMINDER_PROMPT).toContain("wrong model as the subject first");
});

test("root turn: system ends with the root card mode; user is the question and reminder", () => {
  const request = buildAnswerRequest({
    context: contextOf(promptNode("What is congestion control?", ""), [], true),
  });

  expect(request.messages).toEqual([
    { role: "system", content: rootSystem },
    { role: "user", content: ask("What is congestion control?") },
  ]);
  // A response schema disables tools, so the generator is free-form.
  expect(request.responseFormat).toBeUndefined();
});

test("drill turn: ancestors are real user/assistant turns, then the current user", () => {
  const rootAsset = { url: "https://x.example/root.png", kind: "image" as const, name: "root.png" };
  const childAsset = { url: "https://x.example/child.pdf", kind: "pdf" as const, name: "child.pdf" };
  const sibling = { url: "https://x.example/sibling.png", kind: "image" as const, name: "sibling.png" };

  const request = buildAnswerRequest({
    context: contextOf(promptNode("current question", "", [sibling]), [
      promptNode("root question", "root answer", [rootAsset]),
      promptNode("child question", "child answer", [childAsset]),
    ]),
  });

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    {
      role: "user",
      content:
        "root question\n\nAttached assets:\n- https://x.example/root.png · image · root.png",
    },
    { role: "assistant", content: "root answer" },
    {
      role: "user",
      content:
        "child question\n\nAttached assets:\n- https://x.example/child.pdf · pdf · child.pdf",
    },
    { role: "assistant", content: "child answer" },
    {
      role: "user",
      content: ask(
        "current question\n\nAttached assets:\n- https://x.example/sibling.png · image · sibling.png",
      ),
    },
  ]);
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

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    {
      role: "user",
      content: "older\n\nAttached assets:\n- https://x.example/old.png · image · old.png",
    },
    { role: "assistant", content: "answer" },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: ask(
            "look at this\n\nAttached assets:\n- /api/nodes/n/assets/a.png · image · a.png",
          ),
        },
        {
          type: "image_url",
          image_url: { url: `data:image/png;base64,${base64}` },
        },
      ],
    },
  ]);
});

test("the same asset URL is used once per node", () => {
  const asset = { url: "https://x.example/same.png", kind: "image" as const, name: "same.png" };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("two", "", [asset, { ...asset, name: "copy.png" }]), [
      promptNode("one", "answer", [asset, asset]),
    ]),
  });

  expect(request.messages[1].content).toBe(
    "one\n\nAttached assets:\n- https://x.example/same.png · image · same.png",
  );
  expect(request.messages.at(-1)!.content).toBe(
    ask("two\n\nAttached assets:\n- https://x.example/same.png · image · same.png"),
  );
});

test("history keeps the nearest ancestors when the branch exceeds the depth cap", () => {
  const ancestors = Array.from({ length: MAX_ANCESTOR_TURNS + 6 }, (_, index) =>
    promptNode(`question ${index}`, `answer ${index}`),
  );

  const request = buildAnswerRequest({
    context: contextOf(promptNode("latest", ""), ancestors),
  });

  expect(request.messages).toHaveLength(1 + MAX_ANCESTOR_TURNS * 2 + 1);
  expect(request.messages[1].content).toBe("question 6");
  expect(request.messages.at(-1)!.content).toBe(ask("latest"));
});

test("a quoted passage and a preset ride in the current user turn", () => {
  const passage = "the quoted phrase";
  const preset = { label: "Go deeper", instruction: "Expand the mechanism step by step." };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("Why this part?", "", [], passage, preset)),
  });

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    {
      role: "user",
      content: ask(
        "Quoted from an earlier card:\n> the quoted phrase\n\nWhy this part?\n\nPreset: Go deeper — Expand the mechanism step by step.",
      ),
    },
  ]);
});

test("a preset-only ask still sends a turn with a subject", () => {
  const preset = { label: "Example", instruction: "Give one concrete worked example." };
  const request = buildAnswerRequest({
    context: contextOf(promptNode("", "", [], undefined, preset), [
      promptNode("What is a deadlock?", "Two threads wait on each other."),
    ]),
  });

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    { role: "user", content: "What is a deadlock?" },
    { role: "assistant", content: "Two threads wait on each other." },
    { role: "user", content: ask("Example: Give one concrete worked example.") },
  ]);
});

test("a drill keeps the shared prompt and never gets the root card mode", () => {
  const request = buildAnswerRequest({
    context: contextOf(promptNode("Why double per RTT?", ""), [
      promptNode("root", "root answer"),
    ]),
  });

  expect(request.messages[0]).toEqual({ role: "system", content: childSystem });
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

test("a repair bounce keeps the system and ancestors as an exact prefix", () => {
  const context = contextOf(promptNode("Why double per RTT?", ""), [
    promptNode("What is congestion control?", "Grow by one, halve on loss."),
  ]);
  const answer = buildAnswerRequest({ context });
  const repair = buildBounceRequest({
    context,
    draftBody: "Draft body.",
    issues: [{ failureClass: "format", problem: "Unclosed code fence" }],
    branch: "repair",
  });

  expect(repair.messages.slice(0, answer.messages.length - 1)).toEqual(
    answer.messages.slice(0, -1),
  );
  const answerAsk = contentText(answer.messages.at(-1)!.content);
  const repairAsk = contentText(repair.messages[answer.messages.length - 1]!.content);
  expect(answerAsk.startsWith(repairAsk)).toBe(true);
});

test("a repair bounce is user, assistant draft, then user revision", () => {
  const request = buildBounceRequest({
    context: contextOf(promptNode("Why double per RTT?", "")),
    draftBody: "Draft body.",
    issues: [{ failureClass: "format", problem: "Unclosed code fence" }],
    branch: "repair",
  });

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    { role: "user", content: "Why double per RTT?" },
    { role: "assistant", content: "Draft body." },
    {
      role: "user",
      content: ask(
        [
          "## Revision",
          "Fix every blocking issue in your previous draft above. Preserve what works and stay on the same subject.",
          "",
          "Blocking issues:",
          "- [format] Unclosed code fence",
          "",
          "Reviewer's note:",
          "None.",
          "",
          "Return only the corrected Markdown body. Do not add commentary around it. Same voice and limit as a fresh card: under 250 words.",
        ].join("\n"),
      ),
    },
  ]);
});

test("a restart bounce keeps one user turn by folding the revision into it", () => {
  const request = buildBounceRequest({
    context: contextOf(promptNode("Why double per RTT?", "")),
    draftBody: "Bad draft.",
    issues: [{ failureClass: "language", problem: "Written in Russian" }],
    branch: "restart",
  });

  expect(request.messages).toEqual([
    { role: "system", content: childSystem },
    {
      role: "user",
      content: ask(
        [
          "Why double per RTT?",
          "",
          "## Revision",
          "Start over. The previous attempt failed an identity check, so write a fresh answer from scratch. Ignore the old attempt.",
          "",
          "Blocking issues:",
          "- [language] Written in Russian",
          "",
          "Reviewer's note:",
          "None.",
          "",
          "Return only the corrected Markdown body. Do not add commentary around it. Same voice and limit as a fresh card: under 250 words.",
        ].join("\n"),
      ),
    },
  ]);
});

test("the critic gets its own system and a single full user turn", () => {
  const request = buildReviewRequest({
    context: contextOf(promptNode("What is congestion control?", ""), [], true),
    body: "Grow by one segment per RTT, halve on loss.",
  });

  const followupRule = fillPrompt(CRITIC_FOLLOWUPS_ROOT_DIRECTIVE, {
    min: "3",
    max: "5",
  });
  expect(request.messages).toEqual([
    {
      role: "system",
      content: fillPrompt(CRITIC_SYSTEM_PROMPT, { followupRule }),
    },
    {
      role: "user",
      content: [
        "## Review this card",
        "What the card answers:",
        "What is congestion control?",
        "",
        "<answer>",
        "Grow by one segment per RTT, halve on loss.",
        "</answer>",
        "",
        "Return the review JSON: title, followups, blockingIssues, and minorIssues.",
      ].join("\n"),
    },
  ]);
  expect(request.responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "answer_review_root" },
  });
});

test("the critic schema makes each style rule a described field", () => {
  const request = buildReviewRequest({
    context: contextOf(promptNode("What is congestion control?", ""), [], true),
    body: "Grow by one segment per RTT, halve on loss.",
  });
  type FieldSchema = { type?: string; description?: string };
  const schema = request.responseFormat as {
    json_schema: {
      schema: {
        properties: {
          blockingIssues: {
            required: string[];
            properties: Record<string, FieldSchema>;
          };
        };
      };
    };
  };
  const blocking = schema.json_schema.schema.properties.blockingIssues;

  expect(blocking.required).toEqual(
    expect.arrayContaining([
      "core",
      "framing",
      "mental-model",
      "llm-smell",
      "formatting",
      "grounding",
    ]),
  );
  expect(blocking.properties.core).toMatchObject({ type: "string" });
  expect(blocking.properties.core.description).toContain("central idea");
  expect(blocking.properties.framing.description).toContain("not X");
  expect(blocking.properties["llm-smell"].description).toContain("Equal-weight");
  expect(blocking.properties.format).toBeUndefined();
  expect(blocking.properties.links).toBeUndefined();
});

test("the gap turn is one system message plus one user message", () => {
  const gap = buildGapRequest({
    question: "Q",
    answer: "A",
    prediction: "P",
  });

  expect(gap.messages).toEqual([
    { role: "system", content: GAP_SYSTEM_PROMPT },
    {
      role: "user",
      content: fillPrompt(GAP_PROMPT, { question: "Q", answer: "A", prediction: "P" }),
    },
  ]);
});
