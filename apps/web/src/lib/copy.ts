import type { Node as BurrowNode } from "@burrowai/types";

const sources = (node: BurrowNode) =>
  node.sources.length
    ? `\n\nSources\n${node.sources.map((source) => `- [${source.title}](${source.url})`).join("\n")}`
    : "";

const quote = (node: BurrowNode) =>
  node.origin.selectedText ? `> ${node.origin.selectedText.replace(/\n/g, " ")}\n\n` : "";
const prompt = (node: BurrowNode) => {
  const cardQuestion = node.origin.question || node.origin.preset?.label || "";
  return cardQuestion ? `> ${cardQuestion.replace(/\n/g, "\n> ")}\n\n` : "";
};

// Raw Markdown, not rendered DOM: what the model stored is what gets copied.
export const cardMarkdown = (node: BurrowNode) =>
  [`## ${node.title}`, "", prompt(node) + quote(node) + node.markdown.trim(), sources(node)]
    .join("\n")
    .trim();
