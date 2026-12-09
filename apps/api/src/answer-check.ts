import { renderToString } from "katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { AnswerIssue } from "./compose.ts";
import { languageErrors } from "./language.ts";
import { wordCount } from "./text.ts";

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
  return `Prose opens with a windup ("${quotedOpening}"); state the answer in the first sentence`;
};

const flattenMarkdown = (node: MarkdownNode): MarkdownNode[] =>
  (node.children ?? []).flatMap((childNode) => [childNode, ...flattenMarkdown(childNode)]);

const firstErrorLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

// A card teaches one idea. A handful of words is a stray token or a refusal
// fragment, not an answer, so it must not ship as one.
const MIN_ANSWER_WORDS = 6;

// Only the body is checked here. Title and follow-up shape belong to the
// critic's structured record, so a bounce can never touch them.
export async function checkAnswerBody(
  answerBody: string,
  evidenceUrls: ReadonlySet<string> = new Set(),
  askText = "",
): Promise<AnswerIssue[]> {
  const bodyIssues: AnswerIssue[] = [];

  if (!answerBody.trim()) {
    bodyIssues.push({ failureClass: "substance", problem: "Answer body is empty" });
  } else if (wordCount(answerBody) < MIN_ANSWER_WORDS) {
    const bodyWords = wordCount(answerBody);
    bodyIssues.push({
      failureClass: "substance",
      problem: `Answer body is too short to answer anything (${bodyWords} word${bodyWords === 1 ? "" : "s"})`,
    });
  }
  bodyIssues.push(
    ...languageErrors("Answer body", answerBody, askText).map((problem) => ({
      failureClass: "language" as const,
      problem,
    })),
  );
  if ((answerBody.match(CODE_FENCE_PATTERN) ?? []).length % 2) {
    bodyIssues.push({ failureClass: "format", problem: "Unclosed code fence" });
  }
  const windup = windupProblem(answerBody);
  if (windup) bodyIssues.push({ failureClass: "style", problem: windup });

  let markdownTree: MarkdownNode = { type: "root" };
  try {
    markdownTree = markdownParser.parse(answerBody) as MarkdownNode;
  } catch (error) {
    bodyIssues.push({ failureClass: "format", problem: `Markdown error: ${firstErrorLine(error)}` });
  }
  const markdownNodes = flattenMarkdown(markdownTree);
  if (markdownTree.children?.length === 1 && markdownTree.children[0].type === "code") {
    bodyIssues.push({ failureClass: "format", problem: "Answer is wrapped in one code block" });
  }

  const mermaidParser = answerBody.includes("```mermaid")
    ? (await import("mermaid")).default
    : null;
  for (const markdownNode of markdownNodes) {
    if (markdownNode.type === "inlineMath" || markdownNode.type === "math") {
      try {
        renderToString(markdownNode.value ?? "", {
          throwOnError: true,
          displayMode: markdownNode.type === "math",
        });
      } catch (error) {
        bodyIssues.push({
          failureClass: "format",
          problem: `Math error: ${firstErrorLine(error)}`,
        });
      }
    }
    if (mermaidParser && markdownNode.type === "code" && markdownNode.lang === "mermaid") {
      try {
        await mermaidParser.parse(markdownNode.value ?? "");
      } catch (error) {
        const parserMessage = firstErrorLine(error);
        // The parser occasionally wants browser globals it does not need for
        // syntax. That is a checker limitation, not a bad diagram.
        if (!/DOMPurify|document is not defined|window is not defined/i.test(parserMessage)) {
          bodyIssues.push({
            failureClass: "format",
            problem: `Mermaid error: ${parserMessage}`,
          });
        }
      }
    }
    if (
      (markdownNode.type === "link" ||
        markdownNode.type === "image" ||
        markdownNode.type === "definition") &&
      markdownNode.url
    ) {
      const linkUrl = markdownNode.url;
      if (!WEB_URL_PATTERN.test(linkUrl)) {
        bodyIssues.push({
          failureClass: "links",
          problem: `Answer link is not HTTP(S): ${linkUrl}`,
        });
      } else if (evidenceUrls.size && linkUrl.startsWith("http") && !evidenceUrls.has(linkUrl)) {
        bodyIssues.push({
          failureClass: "links",
          problem: `Answer link is not in evidence: ${linkUrl}; allowed: ${[...evidenceUrls].join(", ")}`,
        });
      }
    }
  }

  return bodyIssues;
}
