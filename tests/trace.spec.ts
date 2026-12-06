import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { startTraceMaintenance, trace } from "../apps/api/src/trace.ts";
import { resetTraceStore } from "../apps/api/src/trace-store.ts";

let dir = "";
let path = "";

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "burrowai-trace-"));
  path = join(dir, "burrowai.db");
  process.env.TRACE_DB_PATH = path;
  process.env.TRACE_ENABLED = "1";
  process.env.TRACE_STDOUT = "0";
  resetTraceStore();
});

test.afterEach(() => {
  resetTraceStore();
  for (const key of [
    "TRACE_DB_PATH",
    "TRACE_ENABLED",
    "TRACE_STDOUT",
    "TRACE_SUCCESS_RETENTION_DAYS",
    "TRACE_GRACE_MS",
  ])
    delete process.env[key];
  rmSync(dir, { recursive: true, force: true });
});

const rows = <T>(sql: string, ...params: (string | number)[]): T[] => {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
};

const write = (sql: string) => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

test("run, traced, events, attrs, and describe are stored", async () => {
  const result = await trace.run(
    {
      name: "answer",
      trigger: "ask",
      email: "demo@burrowai.dev",
      burrowId: "burrow_1",
      nodeId: "node_1",
      attrs: { parentId: "root", prediction: false },
    },
    async (run) => {
      run.event("run.progress", { line: "writing" });
      run.set({ model: "mock/chat" });
      const value = await trace.traced(
        "model.call",
        { purpose: "answer" },
        async () => "reply",
        (text) => ({ chars: text.length }),
      );
      expect(value).toBe("reply");
      run.finish("ok");
      return 7;
    },
  );

  expect(result).toBe(7);
  const [root] = rows<{
    trace_id: string;
    name: string;
    trigger: string;
    status: string;
    email: string;
    burrow_id: string;
    node_id: string;
    attrs_json: string;
    events_json: string;
  }>("SELECT * FROM traces");
  expect(root).toMatchObject({
    name: "answer",
    trigger: "ask",
    status: "ok",
    email: "demo@burrowai.dev",
    burrow_id: "burrow_1",
    node_id: "node_1",
  });
  expect(JSON.parse(root.attrs_json)).toMatchObject({
    parentId: "root",
    prediction: false,
    model: "mock/chat",
  });
  expect(JSON.parse(root.events_json)).toContainEqual(
    expect.objectContaining({ name: "run.progress", attrs: { line: "writing" } }),
  );

  const [span] = rows<{
    name: string;
    kind: string;
    status: string;
    parent_span_id: string;
    attrs_json: string;
  }>("SELECT * FROM spans WHERE trace_id = ?", root.trace_id);
  expect(span).toMatchObject({
    name: "model.call",
    kind: "model",
    status: "ok",
    parent_span_id: root.trace_id,
  });
  expect(JSON.parse(span.attrs_json)).toMatchObject({ purpose: "answer", chars: 5 });
});

test("traced rethrows and stores failure detail", async () => {
  await expect(
    trace.run({ name: "answer", trigger: "ask" }, async () => {
      await trace.traced("model.call", { purpose: "answer" }, async () => {
        throw new Error("boom");
      });
    }),
  ).rejects.toThrow("boom");

  const [root] = rows<{ status: string; error_json: string }>("SELECT * FROM traces");
  expect(root.status).toBe("error");
  expect(JSON.parse(root.error_json)).toMatchObject({ message: "boom" });

  const [span] = rows<{ status: string; error_json: string }>("SELECT * FROM spans");
  expect(span.status).toBe("error");
  expect(JSON.parse(span.error_json)).toMatchObject({ message: "boom" });
});

test("manual spans close once and calls without a run stay untraced", async () => {
  await trace.run({ name: "request", trigger: "request" }, async () => {
    const span = trace.span("db.write", { table: "nodes" });
    span.set({ op: "update" });
    span.end();
    span.end();
  });

  expect(await trace.traced("noop", {}, async () => 1)).toBe(1);
  expect(rows("SELECT * FROM traces")).toHaveLength(1);

  const [span] = rows<{ name: string; kind: string; status: string; attrs_json: string }>(
    "SELECT * FROM spans",
  );
  expect(span).toMatchObject({ name: "db.write", kind: "db", status: "ok" });
  expect(JSON.parse(span.attrs_json)).toMatchObject({ table: "nodes", op: "update" });
});

test("retry traces link to the previous run for the node", async () => {
  await trace.run({ name: "answer", trigger: "ask", nodeId: "node_1" }, async () => {});
  await new Promise((resolve) => setTimeout(resolve, 2));
  await trace.run({ name: "answer", trigger: "retry", nodeId: "node_1" }, async () => {});

  const runs = rows<{ trace_id: string; parent_trace_id: string; link_kind: string }>(
    "SELECT * FROM traces ORDER BY rowid",
  );
  expect(runs).toHaveLength(2);
  expect(runs[1]).toMatchObject({
    parent_trace_id: runs[0].trace_id,
    link_kind: "retry",
  });
});

test("cancelled and timeout statuses survive the root close", async () => {
  await trace.run({ name: "answer", trigger: "ask" }, async (run) => {
    run.finish("timeout", "Timed out");
  });
  const [root] = rows<{ status: string; error_json: string }>("SELECT * FROM traces");
  expect(root.status).toBe("timeout");
  expect(JSON.parse(root.error_json)).toMatchObject({ message: "Timed out" });
});

test("maintenance purges success, keeps failures, and sweeps interrupted roots", async () => {
  await trace.run({ name: "answer", trigger: "ask" }, async () => {});
  await trace
    .run({ name: "answer", trigger: "ask" }, async () => {
      throw new Error("boom");
    })
    .catch(() => undefined);
  // A root left running is exactly what a killed process leaves behind.
  write(
    `INSERT INTO traces (trace_id, trigger, name, status, started_at, schema_version, attrs_json, events_json)
     VALUES ('crashed', 'ask', 'answer', 'running', ${Date.now() - 1000}, 1, '{}', '[]')`,
  );

  process.env.TRACE_SUCCESS_RETENTION_DAYS = "0";
  process.env.TRACE_GRACE_MS = "0";
  startTraceMaintenance();
  // The maintenance root closes on a microtask after the synchronous purge.
  await new Promise((resolve) => setTimeout(resolve, 20));

  const runs = rows<{ name: string; trigger: string; status: string; attrs_json: string }>(
    "SELECT * FROM traces ORDER BY rowid",
  );
  expect(runs.map((run) => [run.name, run.status])).toEqual([
    ["answer", "error"],
    ["answer", "interrupted"],
    ["maintenance.purge", "ok"],
  ]);
  expect(JSON.parse(runs[2].attrs_json)).toMatchObject({
    deletedSuccess: 1,
    deletedFailure: 0,
    interrupted: 1,
  });
});

test("tracing is fail-open when the store cannot be opened", async () => {
  // A directory is not a database, so every write fails.
  process.env.TRACE_DB_PATH = dir;
  resetTraceStore();

  const result = await trace.run({ name: "answer", trigger: "ask" }, async (run) => {
    run.event("run.progress", { line: "writing" });
    return trace.traced("model.call", {}, async () => 42);
  });

  expect(result).toBe(42);
  expect(existsSync(path)).toBe(false);
});

test("business modules never import the trace store", () => {
  const root = fileURLToPath(new URL("../apps/api/src/", import.meta.url));
  const offenders = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".ts") && !["trace.ts", "trace-store.ts"].includes(file))
    .filter((file) => readFileSync(join(root, file), "utf8").includes("trace-store"));
  expect(offenders).toEqual([]);
});
