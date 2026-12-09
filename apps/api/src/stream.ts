import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type { Event, Node } from "@burrowai/types";
import type { AuthContext } from "./auth.ts";
import { getNode, putNode } from "./db.ts";
import { getRun, subscribe, type Run } from "./runs.ts";

// A comment frame keeps proxies and mobile radios from closing a stream that is
// quiet during a slow search; clients ignore frames with no data line.
const HEARTBEAT_MS = Number(process.env.SSE_HEARTBEAT_MS ?? 15_000);

// A run lives only in memory, so a restart leaves its row pending with no owner.
const INTERRUPTED_REASON = "The server restarted before this answer finished.";

const settled = (node: Node): Event => ({
  nodeId: node.id,
  type: node.status === "answered" ? "node.done" : "node.error",
  node,
});

// Subscribe for the life of the response; an aborted client unsubscribes early
// and stops receiving writes.
function attach(stream: SSEStreamingApi, run: Run) {
  const unsubscribe = subscribe(run, async (event) => {
    if (stream.aborted) return;
    await stream.writeSSE({ data: JSON.stringify(event) });
  });
  stream.onAbort(unsubscribe);
  return unsubscribe;
}

export const relay = (c: AuthContext, userId: string, run: Run, nodeId: string) =>
  streamSSE(c, async (stream) => {
    const unsubscribe = attach(stream, run);
    const heartbeat = setInterval(() => {
      if (!stream.aborted) void stream.write(": ping\n\n");
    }, HEARTBEAT_MS);
    stream.onAbort(() => clearInterval(heartbeat));
    try {
      await run.done;
      const node = getNode(userId, nodeId);
      if (node && !stream.aborted) {
        await stream.writeSSE({ data: JSON.stringify(settled(node)) });
      }
    } finally {
      clearInterval(heartbeat);
      unsubscribe();
    }
  });

export const streamNode = (c: AuthContext) => {
  const userId = c.get("userId");
  const nodeId = c.req.param("id") ?? "";
  const run = getRun(userId, nodeId);

  if (run) {
    const lastEventId = c.req.header("last-event-id") ?? null;
    return run.trace.traced(
      "stream.attach",
      { lastEventId, reconnect: Boolean(lastEventId) },
      async () => relay(c, userId, run, nodeId),
    );
  }

  const stored = getNode(userId, nodeId);
  if (!stored) return c.json({ error: "node not found" }, 404);

  // No run means it died with an earlier process; settle the leftover row and
  // say why, so an interrupted answer never looks like a deliberate stop.
  const node =
    stored.status === "pending"
      ? { ...stored, status: "stopped" as const, error: INTERRUPTED_REASON, updatedAt: Date.now() }
      : stored;
  if (node !== stored) putNode(userId, node);

  return streamSSE(c, async (stream) => {
    await stream.writeSSE({ data: JSON.stringify(settled(node)) });
  });
};
