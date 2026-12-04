import { renderToString } from "katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseHeader } from "@burrowai/types";

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  lang?: string | null;
  children?: MdNode[];
};

// Same parser chain the renderer uses, so the check sees the document as it will render.
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const FENCES = /^```/gm;
const WEB_URL = /^(https?:\/\/|\/)/;

// Windups: the model clearing its throat instead of answering. Only its own
// prose is judged — code, quotes and headings pass untouched.
const WINDUP =
  /^(let'?s|let us|let me|sure|certainly|of course|absolutely|indeed|great question|good question|nice question|excellent question|that'?s a (great|good|fair) question|here'?s|here is|here are|below is|below are|the following|in this (answer|response|section|post|article|guide|explanation)|i'?ll|i will|we'?ll|we will|you'?re asking|you are asking|you'?ve asked|the question (is|asks)|to answer (this|your|that)|to understand (this|that|why|how)|first,? let|before we|as (we|you) (know|may know)|as mentioned|happy to help|i'?d be happy|welcome|hello|hi there|thanks for|without further ado|buckle up|strap in|read on|keep reading|this is where it gets interesting|dive in|jump in)/i;

const proseOf = (body: string) =>
  body
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^\s*>.*$/gm, "")
    .trim();

// The first paragraph it wrote, headings aside, split into sentences: a windup
// can trail a soft opener, so every sentence start in that paragraph counts.
const opening = (text: string) => {
  const block =
    text
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .find((part) => part && !part.startsWith("#")) ?? "";
  return block
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[#>*\-+\d.|:_*~"'`\s]+/, ""))
    .find((sentence) => WINDUP.test(sentence));
};

const styleErrors = (body: string) => {
  const answerText = proseOf(body);
  const windup = answerText ? opening(answerText) : undefined;
  if (!windup) return [];
  const said = windup.split(/\s+/).slice(0, 4).join(" ");
  return [`Prose opens with a windup ("${said}"); state the answer in the first sentence`];
};

const flatten = (node: MdNode): MdNode[] =>
  (node.children ?? []).flatMap((child) => [child, ...flatten(child)]);

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

export async function validateAnswer(
  raw: string,
  evidence: ReadonlySet<string> = new Set(),
  isRoot = false,
) {
  const { meta, body } = parseHeader(raw);
  const errors: string[] = [];

  if (!meta.title.trim()) errors.push("TITLE is missing");
  const [minFollowups, maxFollowups] = isRoot ? [3, 5] : [2, 3];
  if (meta.followups.length < minFollowups || meta.followups.length > maxFollowups) {
    errors.push(`FOLLOWUPS must list ${minFollowups}–${maxFollowups} questions`);
  }
  if (!body.trim()) errors.push("Answer body is empty");
  if ((body.match(FENCES) ?? []).length % 2) errors.push("Unclosed code fence");
  errors.push(...styleErrors(body));

  let tree: MdNode = { type: "root" };
  try {
    tree = markdown.parse(body) as MdNode;
  } catch (error) {
    errors.push(`Markdown error: ${reason(error)}`);
  }
  const nodes = flatten(tree);
  if (tree.children?.length === 1 && tree.children[0].type === "code") {
    errors.push("Answer is wrapped in one code block");
  }

  const mermaid = body.includes("```mermaid") ? (await import("mermaid")).default : null;
  for (const node of nodes) {
    if (node.type === "inlineMath" || node.type === "math") {
      try {
        renderToString(node.value ?? "", { throwOnError: true, displayMode: node.type === "math" });
      } catch (error) {
        errors.push(`Math error: ${reason(error)}`);
      }
    }
    if (mermaid && node.type === "code" && node.lang === "mermaid") {
      try {
        await mermaid.parse(node.value ?? "");
      } catch (error) {
        errors.push(`Mermaid error: ${reason(error)}`);
      }
    }
    if ((node.type === "link" || node.type === "image" || node.type === "definition") && node.url) {
      if (!WEB_URL.test(node.url)) errors.push(`Answer link is not HTTP(S): ${node.url}`);
      else if (evidence.size && node.url.startsWith("http") && !evidence.has(node.url)) {
        errors.push(`Answer link is not in the search results: ${node.url}`);
      }
    }
  }

  return { meta, body, errors };
}
