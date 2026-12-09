import { expect, test } from "@playwright/test";
import { parseEvents, readEventStream, type Node as BurrowNode } from "@burrowai/types";
import { fixtureBurrow } from "./fixtures.ts";
import { testApp, type TestApp } from "./app-harness.ts";

let api: TestApp;

test.beforeAll(async () => {
  api = await testApp("burrowai-server-");
});

// Starts an ask and returns the still-open response plus the pending node id.
const startAsk = async (ask: string) => {
  const before = new Set((await api.nodes()).map((node) => node.id));
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: ask },
  });
  const node = (await api.nodes()).find((item) => !before.has(item.id));
  if (!node) throw new Error("no pending node");
  return { response, nodeId: node.id };
};

const stream = (nodeId: string) => api.call(`/nodes/${nodeId}/stream`);

test("real server streams ordered events and persists the answer", async () => {
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "Why double per RTT?" },
  });
  expect(response.headers.get("content-type")).toContain("text/event-stream");

  const events = parseEvents(await response.text());
  expect(events[0].type).toBe("node.pending");
  expect(events.at(-1)?.type).toBe("node.done");

  const nodeId = events[0].nodeId;
  expect(nodeId).toMatch(/^[0-9a-f-]{36}$/);
  expect(events.every((event) => event.nodeId === nodeId)).toBe(true);

  const progress = events.flatMap((event) => (event.type === "node.progress" ? [event.line] : []));
  expect(progress[0]).toBe("Writing the answer…");

  const metaAt = events.findIndex((event) => event.type === "node.meta");
  const firstTokenAt = events.findIndex((event) => event.type === "node.token");
  expect(metaAt).toBeGreaterThan(0);
  expect(firstTokenAt).toBeGreaterThan(metaAt);

  const meta = events[metaAt];
  if (meta.type !== "node.meta") throw new Error("no meta");
  expect(meta.title).toBe("Why double per RTT?");
  // Sources are server-owned: no search provider is configured in this harness,
  // so a URL read has nothing to attach.
  expect(meta.sources).toEqual([]);
  // Lineage size arrives with the terminal node, after the critic and body stream.
  expect(meta).not.toHaveProperty("ctxTokens");

  const body = events
    .flatMap((event) => (event.type === "node.token" ? [event.text] : []))
    .join("");
  expect(body.trim().length).toBeGreaterThan(0);
  expect(body).not.toContain("TITLE:");
  expect(body).not.toContain("SOURCES:");

  const burrow = (await (await api.call(`/burrows/${fixtureBurrow.id}`)).json()) as {
    nodes: BurrowNode[];
  };
  const saved = burrow.nodes.find((node) => node.id === nodeId);
  expect(saved?.status).toBe("answered");
  expect(saved?.markdown).toBe(body);
  expect(saved?.ctxTokens).toBe(1500);

  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("no terminal node");
  expect(done.node.markdown).toBe(body);
  expect(done.node.status).toBe("answered");

  // Progress is live-only: it never reaches a stored node.
  expect(saved).not.toHaveProperty("progress");
});

test("a prediction streams its gap after the answer and persists both", async () => {
  const prediction = "I expect the window to shrink after every loss.";
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "Why double per RTT?" },
    prediction,
  });
  const events = parseEvents(await response.text());

  const answerTokens = events.flatMap((event) =>
    event.type === "node.token" ? [event.text] : [],
  );
  const gapTokens = events.flatMap((event) =>
    event.type === "node.gap.token" ? [event.text] : [],
  );
  expect(answerTokens.length).toBeGreaterThan(0);
  expect(gapTokens.length).toBeGreaterThan(0);
  const lastAnswerAt = events.map((event) => event.type).lastIndexOf("node.token");
  expect(events.findIndex((event) => event.type === "node.gap.token")).toBeGreaterThan(lastAnswerAt);

  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("no terminal node");
  expect(done.node.prediction).toBe(prediction);
  expect(done.node.gap).toContain("Your prediction got the main idea");
  expect(done.node.markdown).toBe(answerTokens.join(""));
  // The gap call must not change the lineage size.
  expect(done.node.ctxTokens).toBe(1500);

  const saved = (await api.nodes()).find((node) => node.id === done.node.id);
  expect(saved?.prediction).toBe(prediction);
  expect(saved?.gap).toBe(done.node.gap);
  expect(saved?.ctxTokens).toBe(1500);
});

test("a provider without usage stores no lineage size", async () => {
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "zznotokens explain congestion" },
  });
  const events = parseEvents(await response.text());
  const meta = events.find((event) => event.type === "node.meta");
  expect(meta).not.toHaveProperty("ctxTokens");

  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("no terminal node");
  expect(done.node.ctxTokens).toBeUndefined();

  const saved = (await api.nodes()).find((node) => node.id === done.node.id);
  expect(saved?.ctxTokens).toBeUndefined();
});

test("a failed gap step keeps the answer but settles the node failed", async () => {
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "Why double per RTT?" },
    prediction: "zzgapfail server",
  });
  const events = parseEvents(await response.text());
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("no terminal error");

  expect(done.node.status).toBe("failed");
  expect(done.node.error).toBe("Gap model failed");
  expect(done.node.markdown.length).toBeGreaterThan(0);
  expect(done.node.prediction).toBe("zzgapfail server");
  expect(done.node.gap).toBeUndefined();
  expect(events.some((event) => event.type === "node.gap.token")).toBe(false);
});

test("a pending row exists mid-run and settles when the run ends", async () => {
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "When does the row land?" },
  });

  let nodeId = "";
  let sawPending = false;
  await readEventStream(response.body!, async (event) => {
    nodeId ||= event.nodeId;
    if (event.type !== "node.pending") return;
    const saved = (await api.nodes()).find((node) => node.id === nodeId);
    expect(saved?.status).toBe("pending");
    sawPending = true;
  });

  expect(sawPending).toBe(true);
  expect((await api.nodes()).find((node) => node.id === nodeId)?.status).toBe("answered");
});

test("a second client attaches to a running node without a second run", async () => {
  const { response, nodeId } = await startAsk("Can someone watch?");
  const started = response.text();

  // Issued while the first request is still streaming: the run is live.
  const attached = parseEvents(await (await stream(nodeId)).text());
  const done = attached.at(-1);
  if (done?.type !== "node.done") throw new Error("attach got no terminal");
  expect(done.node.id).toBe(nodeId);
  expect(done.node.status).toBe("answered");
  expect(done.node.markdown.length).toBeGreaterThan(0);
  expect(attached.some((event) => event.type === "node.token")).toBe(true);

  await started;
  expect((await api.nodes()).filter((node) => node.id === nodeId)).toHaveLength(1);
});

test("attaching to a settled node replays its terminal node", async () => {
  const response = await api.post("/ask", {
    parentId: "node_root",
    origin: { question: "Replay after the fact?" },
  });
  const events = parseEvents(await response.text());
  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("no terminal event");
  const nodeId = done.node.id;

  const replay = parseEvents(await (await stream(nodeId)).text());
  const again = replay.at(-1);
  if (again?.type !== "node.done") throw new Error("no replayed terminal");
  expect(again.node).toEqual(done.node);
});

test("attaching to an unknown node is 404", async () => {
  expect((await stream("does-not-exist")).status).toBe(404);
});

test("cancelling a run settles the node stopped", async () => {
  const { response, nodeId } = await startAsk("Cancel me?");
  const started = response.text();
  await api.call(`/nodes/${nodeId}/cancel`, { method: "POST" });
  await started;

  expect((await api.nodes()).find((node) => node.id === nodeId)?.status).toBe("stopped");
});

test("cancelling an unknown node is not found", async () => {
  const response = await api.call("/nodes/nope/cancel", { method: "POST" });
  expect(response.status).toBe(404);
});

test("real server rejects an empty ask", async () => {
  expect((await api.post("/ask", { origin: { question: "  " } })).status).toBe(400);
});

test("an answer with no text settles failed and emits no tokens", async () => {
  const { response } = await startAsk("zzempty");
  const events = parseEvents(await response.text());
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("no terminal event");

  expect(done.node.status).toBe("failed");
  expect(done.node.error).toBe("Model returned an empty reply");
  expect(done.node.markdown).toBe("");
  // The server never authors a source from an empty draft.
  expect(done.node.sources).toEqual([]);
  expect(events.some((event) => event.type === "node.token")).toBe(false);
});

test("a root ask names its burrow and never falls back to the primary", async () => {
  // No burrowId: refuse instead of silently landing in the account's first burrow.
  expect(
    (await api.post("/ask", { parentId: null, origin: { question: "orphan root" } })).status,
  ).toBe(400);
  // The fixture burrow already has its one root.
  expect(
    (
      await api.post("/ask", {
        parentId: null,
        burrowId: fixtureBurrow.id,
        origin: { question: "second root" },
      })
    ).status,
  ).toBe(409);
  // A child cannot follow a parent from another burrow; the stale parent is
  // refused before any write.
  expect(
    (
      await api.post("/ask", {
        parentId: "node_root",
        burrowId: "burrow_second",
        origin: { question: "stale parent" },
      })
    ).status,
  ).toBe(409);

  expect((await api.nodes()).filter((node) => node.parentId === null)).toHaveLength(1);
  const second = (await (await api.call("/burrows/burrow_second")).json()) as {
    nodes: BurrowNode[];
  };
  expect(second.nodes).toEqual([]);
});
