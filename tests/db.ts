import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { demoCredentials, fixtureBurrow, fixtureNodes } from "./fixtures.ts";
import { seedDemo } from "./seed.ts";

// Keep in sync with the webServer DATA_DIR in playwright.config.ts. Workspace
// scripts run from apps/api, so DATA_DIR resolves under that package.
export const TEST_DB_PATH = join(process.cwd(), "apps/api/data/test/burrowai.db");

// Full reseed: fixtures are the only rows, so renames, deletes, positions and
// settings from earlier specs cannot leak into the next one.
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// An in-flight run saves its node when it settles, which would resurrect a row
// deleted mid-run. Wait for quiet first, so every spec starts from the fixtures.
function settle(db: DatabaseSync) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const row = db.prepare("SELECT count(*) AS n FROM nodes WHERE status = 'pending'").get() as {
      n: number;
    };
    if (row.n === 0) return;
    sleep(50);
  }
}

export function resetDemoBurrow() {
  const db = new DatabaseSync(TEST_DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000");
  settle(db);
  db.exec("PRAGMA foreign_keys = ON");
  db.prepare("DELETE FROM users WHERE id != ?").run(fixtureBurrow.userId);
  db.close();
  seedDemo(dirname(TEST_DB_PATH));
}

const read = <T>(sql: string, ...params: (string | number)[]) => {
  const db = new DatabaseSync(TEST_DB_PATH);
  try {
    return db.prepare(sql).get(...params) as T | undefined;
  } finally {
    db.close();
  }
};

// Tests that assert on server rows (rename, delete, position) read them here.
export const readProviderRow = () =>
  read<{
    model_base_url: string | null;
    model_name: string | null;
    model_api_key_enc: Uint8Array | null;
  }>("SELECT model_base_url, model_name, model_api_key_enc FROM users WHERE id = ?", fixtureBurrow.userId);

export const readNodeRow = (id: string) =>
  read<{
    title: string;
    deleted_at: number | null;
    position_x: number;
    position_y: number;
    attachments: string;
  }>(
    "SELECT title, deleted_at, position_x, position_y, attachments FROM nodes WHERE id = ?",
    id,
  );

type AssetRow = {
  id: string;
  node_id: string;
  url: string;
  kind: string;
  mime: string;
  name: string;
  size: number;
  data_base64: string;
  thumb_base64: string | null;
};

export const readAssets = (nodeId: string) => {
  const db = new DatabaseSync(TEST_DB_PATH);
  try {
    return db
      .prepare(
        "SELECT id, node_id, url, kind, mime, name, size, data_base64, thumb_base64 FROM node_assets WHERE node_id = ? ORDER BY created_at, id",
      )
      .all(nodeId) as AssetRow[];
  } finally {
    db.close();
  }
};

export const countAssets = () =>
  read<{ n: number }>("SELECT count(*) AS n FROM node_assets")?.n ?? 0;

type SettingsRow = {
  theme: string;
  reading_size: number;
  presets_linked: number;
  selection_presets: string | null;
  followup_presets: string | null;
};

// Tests assert the stored columns directly, not a remapped shape.
export const readSettingsRow = () =>
  read<SettingsRow>(
    "SELECT theme, reading_size, presets_linked, selection_presets, followup_presets FROM users WHERE email = ?",
    demoCredentials.email,
  );

// Used by the one test that proves asking without a provider fails clearly.
export function clearProviders() {
  const db = new DatabaseSync(TEST_DB_PATH);
  try {
    db.prepare(
      "UPDATE users SET model_base_url = NULL, model_name = NULL, model_api_key_enc = NULL, search_base_url = NULL, search_model = NULL, search_api_key_enc = NULL",
    ).run();
  } finally {
    db.close();
  }
}

// One extra card for a test burrow: its markdown is the mock-provider knob.
export function addCard(
  markdown: string,
  burrowId = fixtureBurrow.id,
  parentId: string | null = fixtureNodes[0].id,
) {
  const db = new DatabaseSync(TEST_DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  const now = Date.now();
  try {
    db.prepare(
      `INSERT INTO nodes
         (id, burrow_id, parent_id, title, markdown, origin, sources, followups, attachments,
          status, error, position_x, position_y, created_at, updated_at)
       VALUES (?, ?, ?, 'Marker card', ?, ?, '[]', '[]', '[]', 'answered', '', 2000, 0, ?, ?)`,
    ).run(
      randomUUID(),
      burrowId,
      parentId,
      markdown,
      JSON.stringify({ question: "Marker card" }),
      now,
      now,
    );
  } finally {
    db.close();
  }
}

export function clearTts() {
  const db = new DatabaseSync(TEST_DB_PATH);
  try {
    db.prepare(
      "UPDATE users SET tts_base_url = NULL, tts_model = NULL, tts_api_key_enc = NULL",
    ).run();
  } finally {
    db.close();
  }
}

// Removes the marker card that makes the mock provider fail, so a retry can
// succeed after the first attempt was meant to fail.
export function removeCardsWithMarkdown(
  markdown: string,
  burrowId = fixtureBurrow.id,
) {
  const db = new DatabaseSync(TEST_DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  try {
    db.prepare("DELETE FROM nodes WHERE burrow_id = ? AND markdown = ?").run(
      burrowId,
      markdown,
    );
  } finally {
    db.close();
  }
}

// Matches the API's DATA_DIR layout (db at the root, audio beside it).
export const recapAudioPath = (recapId: string) =>
  join(dirname(TEST_DB_PATH), "recaps", `${recapId}.mp3`);

export function readViewport() {
  const row = read<{ viewport: string }>(
    "SELECT viewport FROM burrows WHERE id = ?",
    fixtureBurrow.id,
  );
  return JSON.parse(row?.viewport ?? "{}") as { x: number; y: number; zoom: number };
}

type TraceRow = {
  trace_id: string;
  parent_trace_id: string | null;
  link_kind: string | null;
  node_id: string | null;
  trigger: string;
  name: string;
  status: string;
  attrs_json: string;
  events_json: string;
  error_json: string | null;
};

type SpanRow = {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: string;
  status: string;
  attrs_json: string;
  events_json: string;
  error_json: string | null;
};

const readAll = <T>(sql: string, params: (string | number)[], dbPath = TEST_DB_PATH) => {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
};

// A spawned API writes its own DATA_DIR, so the path is overridable.
export const readTraces = (nodeId: string, dbPath = TEST_DB_PATH) =>
  readAll<TraceRow>(
    "SELECT * FROM traces WHERE node_id = ? ORDER BY started_at, rowid",
    [nodeId],
    dbPath,
  );

// Recap roots carry a burrow but no node, so query by burrow.
export const readBurrowTraces = (burrowId: string) =>
  readAll<TraceRow>(
    "SELECT * FROM traces WHERE burrow_id = ? ORDER BY started_at, rowid",
    [burrowId],
  );

export const readSpans = (traceId: string) =>
  readAll<SpanRow>(
    "SELECT * FROM spans WHERE trace_id = ? ORDER BY started_at, rowid",
    [traceId],
  );
