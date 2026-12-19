import { renderToString } from "katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { AnswerIssue } from "./compose.ts";
import { languageErrors } from "./language.ts";
import { proseWordCount } from "./text.ts";

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  lang?: string | null;
  children?: MarkdownNode[];
};

// Same parser chain the renderer uses, so the check sees the document as it will render.
const markdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const CODE_FENCE_PATTERN = /^```/gm;
const WEB_URL_PATTERN = /^(https?:\/\/|\/)/;

// Windups: the model clearing its throat instead of answering. Only its own
// prose is judged — code, quotes and headings pass untouched.
const WINDUP_PATTERN =
  /^(let'?s|let us|let me|sure|certainly|of course|absolutely|indeed|great question|good question|nice question|excellent question|that'?s a (great|good|fair) question|here'?s|here is|here are|below is|below are|the following|in this (answer|response|section|post|article|guide|explanation)|i'?ll|i will|we'?ll|we will|you'?re asking|you are asking|you'?ve asked|the question (is|asks)|to answer (this|your|that)|to understand (this|that|why|how)|first,? let|before we|as (we|you) (know|may know)|as mentioned|happy to help|i'?d be happy|welcome|hello|hi there|thanks for|without further ado|buckle up|strap in|read on|keep reading|this is where it gets interesting|dive in|jump in)/i;

const proseWithoutCodeOrQuotes = (answerBody: string) =>
  answerBody
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^\s*>.*$/gm, "")
    .trim();

// The first paragraph it wrote, headings aside, split into sentences: a windup
// can trail a soft opener, so every sentence start in that paragraph counts.
const findWindupSentence = (proseText: string) => {
  const firstBlock =
    proseText
      .split(/\n{2,}/)
      .map((block) => block.trim())
      .find((block) => block && !block.startsWith("#")) ?? "";
  return firstBlock
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[#>*\-+\d.|:_*~"'`\s]+/, ""))
    .find((sentence) => WINDUP_PATTERN.test(sentence));
};

const windupProblem = (answerBody: string) => {
  const proseText = proseWithoutCodeOrQuotes(answerBody);
  const windupSentence = proseText ? findWindupSentence(proseText) : undefined;
  if (!windupSentence) return null;
  const quotedOpening = windupSentence.split(/\s+/).slice(0, 4).join(" ");
  return `Prose opens with a windup ("${quotedOpening}"); state the point in the first sentence`;
};

const flattenMarkdown = (node: MarkdownNode): MarkdownNode[] =>
  (node.children ?? []).flatMap((childNode) => [childNode, ...flattenMarkdown(childNode)]);

const firstErrorLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

// A card teaches one idea. A handful of words is a stray token or a refusal
// fragment, not an answer, so it must not ship as one.
const MIN_ANSWER_WORDS = 6;
// The prompt asks for 250; the static check allows 300 so a near miss does not
// bounce. The prompt ceiling is the target, this is the hard stop.
const MAX_ANSWER_WORDS = 300;

const contentIssues = (answerBody: string, askText: string): AnswerIssue[] => {
  const bodyIssues: AnswerIssue[] = [];
  const bodyWords = proseWordCount(answerBody);
  if (!answerBody.trim()) {
    bodyIssues.push({ failureClass: "substance", problem: "Response is empty" });
  } else if (bodyWords < MIN_ANSWER_WORDS) {
    bodyIssues.push({
      failureClass: "substance",
      problem: `Response is too short to say anything useful (${bodyWords} word${bodyWords === 1 ? "" : "s"})`,
    });
  } else if (bodyWords > MAX_ANSWER_WORDS) {
    bodyIssues.push({
      failureClass: "length",
      problem: `Response is over the ${MAX_ANSWER_WORDS}-word ceiling (${bodyWords} words)`,
    });
  }
  bodyIssues.push(
    ...languageErrors("Response", answerBody, askText).map((problem) => ({
      failureClass: "language" as const,
      problem,
    })),
  );
  return bodyIssues;
};

const fenceIssue = (answerBody: string): AnswerIssue | null =>
  (answerBody.match(CODE_FENCE_PATTERN) ?? []).length % 2
    ? { failureClass: "format", problem: "Unclosed code fence" }
    : null;

const parseMarkdown = (answerBody: string): { tree: MarkdownNode; issues: AnswerIssue[] } => {
  try {
    return { tree: markdownParser.parse(answerBody) as MarkdownNode, issues: [] };
  } catch (error) {
    return {
      tree: { type: "root" },
      issues: [
        { failureClass: "format", problem: `Markdown error: ${firstErrorLine(error)}` },
      ],
    };
  }
};

const codeBlockWrappingIssue = (tree: MarkdownNode): AnswerIssue | null =>
  tree.children?.length === 1 && tree.children[0].type === "code"
    ? { failureClass: "format", problem: "Response is wrapped in one code block" }
    : null;

const mathIssue = (node: MarkdownNode): AnswerIssue | null => {
  if (node.type !== "inlineMath" && node.type !== "math") return null;
  try {
    renderToString(node.value ?? "", { throwOnError: true, displayMode: node.type === "math" });
    return null;
  } catch (error) {
    return { failureClass: "format", problem: `Math error: ${firstErrorLine(error)}` };
  }
};

const mermaidIssue = async (
  node: MarkdownNode,
  mermaidParser: { parse: (source: string) => Promise<unknown> } | null,
): Promise<AnswerIssue | null> => {
  if (!mermaidParser || node.type !== "code" || node.lang !== "mermaid") return null;
  try {
    await mermaidParser.parse(node.value ?? "");
    return null;
  } catch (error) {
    const parserMessage = firstErrorLine(error);
    // The parser occasionally wants browser globals it does not need for
    // syntax. That is a checker limitation, not a bad diagram.
    return /DOMPurify|document is not defined|window is not defined/i.test(parserMessage)
      ? null
      : { failureClass: "format", problem: `Mermaid error: ${parserMessage}` };
  }
};

const linkIssue = (
  node: MarkdownNode,
  evidenceUrls: ReadonlySet<string>,
): AnswerIssue | null => {
  const isLink = node.type === "link" || node.type === "image" || node.type === "definition";
  if (!isLink || !node.url) return null;
  if (!WEB_URL_PATTERN.test(node.url)) {
    return { failureClass: "links", problem: `Link is not HTTP(S): ${node.url}` };
  }
  if (evidenceUrls.size && node.url.startsWith("http") && !evidenceUrls.has(node.url)) {
    return {
      failureClass: "links",
      problem: `Link is not in the evidence: ${node.url}; allowed: ${[...evidenceUrls].join(", ")}`,
    };
  }
  return null;
};

// Only the body is checked here. Title and follow-up shape belong to the
// critic's structured record, so a bounce can never touch them.
export async function checkAnswerBody(
  answerBody: string,
  evidenceUrls: ReadonlySet<string> = new Set(),
  askText = "",
): Promise<AnswerIssue[]> {
  const bodyIssues = contentIssues(answerBody, askText);
  const unclosedFence = fenceIssue(answerBody);
  if (unclosedFence) bodyIssues.push(unclosedFence);
  const windup = windupProblem(answerBody);
  if (windup) bodyIssues.push({ failureClass: "core", problem: windup });

  const { tree, issues: parseIssues } = parseMarkdown(answerBody);
  bodyIssues.push(...parseIssues);
  const wrappingIssue = codeBlockWrappingIssue(tree);
  if (wrappingIssue) bodyIssues.push(wrappingIssue);

  const mermaidParser = answerBody.includes("```mermaid")
    ? (await import("mermaid")).default
    : null;
  for (const markdownNode of flattenMarkdown(tree)) {
    const nodeProblems = [
      mathIssue(markdownNode),
      await mermaidIssue(markdownNode, mermaidParser),
      linkIssue(markdownNode, evidenceUrls),
    ];
    bodyIssues.push(...nodeProblems.filter((issue): issue is AnswerIssue => issue !== null));
  }

  return bodyIssues;
}
