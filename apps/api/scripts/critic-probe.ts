// Dev-only: send a bad card and a stored card to the live critic.
import {
  getNode,
  lineageWithAssets,
  listStoredAssets,
  readProviderConfigs,
} from "../src/db.ts";
import { askTextOf, buildReviewRequest, type PromptContext } from "../src/prompt-builder.ts";
import { askStructured, chatCompletion } from "../src/llm.ts";
import { parseAnswerReview } from "../src/compose.ts";

const USER_ID = process.env.USER_ID ?? "user_local_test";
const STORED_NODE = process.env.NODE_ID ?? "0eeafb4e-bba6-4c43-aef6-ea30ae789dae"; // Borderland root
const BAD_BODY = process.env.BAD_BODY ?? `Great question! Let's dive into the fascinating world of bicycle
stability. There are three key concepts to understand: gyroscopic effect, trail, and
center of mass. First, we need to look at angular momentum. In conclusion, a moving
bike is stable for several reasons.`;

const badContext: PromptContext = {
  ancestors: [],
  current: { origin: { question: "Why does a bike stay up when it is moving?" }, markdown: "" },
  isRoot: true,
};

const storedContext = (): PromptContext => {
  const node = getNode(USER_ID, STORED_NODE);
  if (!node) throw new Error("Stored node missing");
  return {
    ancestors: node.parentId ? lineageWithAssets(USER_ID, node.parentId) : [],
    current: {
      origin: node.origin,
      markdown: node.markdown,
      assets: listStoredAssets(USER_ID, node.id),
    },
    isRoot: node.parentId === null,
  };
};

const review = async (label: string, context: PromptContext, body: string) => {
  const request = buildReviewRequest({ context, body });
  const isRoot = Boolean(context.isRoot);
  const askText = askTextOf(context.current.origin);
  const result = await askStructured({
    label,
    messages: request.messages,
    request: async (messages) =>
      (
        await chatCompletion(readProviderConfigs(USER_ID).model!, messages, {
          purpose: "review",
          responseFormat: request.responseFormat,
        })
      ).content,
    check: (content) => parseAnswerReview(content, isRoot, askText),
    onInvalid: (errors) => console.log(`${label} invalid:`, errors),
  });
  console.log(`\n### ${label}`);
  console.log("title:", result.title);
  console.log("blocking:", result.blockingIssues.map((issue) => `[${issue.failureClass}] ${issue.problem}`));
  console.log("minor:", result.minorIssues);
  console.log("summary:", result.revisionSummary);
};

const main = async () => {
  await review("BAD CARD", badContext, BAD_BODY);
  const stored = storedContext();
  await review(`STORED NODE: ${stored.current.origin.question.slice(0, 60)}`, stored, stored.current.markdown);
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
