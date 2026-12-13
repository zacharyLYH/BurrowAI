// Dev-only: run every answered node through the live critic and report blocks.
import { appendFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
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
const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), "apps/api/data/");
const OUT = process.env.OUT ?? join(DATA_DIR, "critic-audit.jsonl");

const nodeIds = () => {
  const db = new DatabaseSync(join(DATA_DIR, "burrowai.db"));
  const rows = db
    .prepare(
      `SELECT n.id FROM nodes n JOIN burrows b ON b.id = n.burrow_id
       WHERE b.user_id = ? AND n.deleted_at IS NULL AND n.status = 'answered'
         AND length(n.markdown) > 0 ORDER BY n.updated_at DESC`,
    )
    .all(USER_ID) as { id: string }[];
  db.close();
  return rows.map((row) => row.id);
};

const contextFor = (nodeId: string): PromptContext => {
  const node = getNode(USER_ID, nodeId);
  if (!node) throw new Error(`Missing node ${nodeId}`);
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

const main = async () => {
  const config = readProviderConfigs(USER_ID).model;
  if (!config) throw new Error("Model not configured");
  const ids = nodeIds();
  writeFileSync(OUT, "");
  console.log(`auditing ${ids.length} answered nodes`);

  const accepted: string[] = [];
  const blocked: { node: string; classes: string[]; problems: string[] }[] = [];
  const classCounts: Record<string, number> = {};
  let minors = 0;

  for (const id of ids) {
    const context = contextFor(id);
    const body = context.current.markdown.trim();
    const request = buildReviewRequest({ context, body });
    const isRoot = Boolean(context.isRoot);
    const askText = askTextOf(context.current.origin);
    try {
      const review = await askStructured({
        label: "Critic audit",
        messages: request.messages,
        request: async (messages) =>
          (
            await chatCompletion(config, messages, {
              purpose: "review",
              responseFormat: request.responseFormat,
            })
          ).content,
        check: (content) => parseAnswerReview(content, isRoot, askText),
        onInvalid: (errors) => console.log(`${id.slice(0, 8)} invalid:`, errors),
      });
      minors += review.minorIssues.length;
      const label = context.current.origin.question.slice(0, 60);
      if (review.blockingIssues.length) {
        const classes = [...new Set(review.blockingIssues.map((issue) => issue.failureClass))];
        for (const failureClass of classes) classCounts[failureClass] = (classCounts[failureClass] ?? 0) + 1;
        blocked.push({
          node: id.slice(0, 8),
          classes,
          problems: review.blockingIssues.map((issue) => `[${issue.failureClass}] ${issue.problem}`),
        });
        appendFileSync(OUT, `${JSON.stringify({ node: id, label, accepted: false, classes, problems: review.blockingIssues.map((issue) => `[${issue.failureClass}] ${issue.problem}`), minors: review.minorIssues })}\n`);
        console.log(`BLOCK ${id.slice(0, 8)} ${classes.join(",")}`);
      } else {
        accepted.push(id);
        appendFileSync(OUT, `${JSON.stringify({ node: id, label, accepted: true, classes: [], problems: [], minors: review.minorIssues })}\n`);
        console.log(`ok    ${id.slice(0, 8)} minors=${review.minorIssues.length}`);
      }
    } catch (error) {
      console.log(`FAIL  ${id.slice(0, 8)} ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const summary = { total: ids.length, accepted: accepted.length, blocked: blocked.length, minors, classCounts };
  writeFileSync(join(DATA_DIR, "critic-audit-summary.json"), JSON.stringify(summary, null, 2));
  console.log("\n--- summary ---");
  console.log(summary);
  for (const item of blocked) {
    console.log(`\n${item.node} ${item.classes.join(",")}`);
    console.log(item.problems.join("\n"));
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
