import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_VIEWPORT,
  type AssetKind,
  type Burrow,
  type NodeAsset,
  type Coords,
  type Node,
  type NodeStatus,
  type Origin,
  type Preset,
  type PushSubscription,
  type SettingsPatch,
  type Size,
  type UserSettings,
  type Viewport,
} from "@burrowai/types";
import type { ProviderConfig } from "./llm.ts";
import { migrate } from "./migrate.ts";
import { seal, unseal } from "./secrets.ts";

type UserRow = {
  id: string;
  email: string;
  created_at: number;
};

type BurrowRow = {
  id: string;
  user_id: string;
  title: string;
  viewport: string;
  created_at: number;
  updated_at: number;
};

type ProviderRow = {
  model_base_url: string | null;
  model_name: string | null;
  model_api_key_enc: Uint8Array | null;
  search_base_url: string | null;
  search_model: string | null;
  search_api_key_enc: Uint8Array | null;
};

type NodeRow = {
  id: string;
  burrow_id: string;
  parent_id: string | null;
  title: string;
  markdown: string;
  origin: string;
  sources: string;
  followups: string;
  attachments: string;
  prediction: string | null;
  gap: string | null;
  ctx_tokens: number | null;
  status: NodeStatus;
  error: string;
  pinned: number;
  position_x: number;
  position_y: number;
  width: number | null;
  height: number | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
};

// Explicit columns: row shapes above are the contract, not whatever SQLite adds.
const USER_COLUMNS = "id, email, created_at";
const BURROW_COLUMNS = "id, user_id, title, viewport, created_at, updated_at";
const NODE_COLUMNS =
  "id, burrow_id, parent_id, title, markdown, origin, sources, followups, attachments, prediction, gap, ctx_tokens, status, error, pinned, position_x, position_y, width, height, deleted_at, created_at, updated_at";
// One field list: reads that only need metadata drop the inline bytes.
const ASSET_META_FIELDS = ["id", "node_id", "url", "kind", "mime", "name", "size", "created_at"];
const ASSET_COLUMNS = [...ASSET_META_FIELDS, "data_base64", "thumb_base64"].join(", ");
const ASSET_META_COLUMNS = ASSET_META_FIELDS.join(", ");

export type User = { id: string; email: string };
export type RefreshRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: number;
};

export const dataDir = process.env.DATA_DIR ?? fileURLToPath(new URL("../../../data/", import.meta.url));
mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(join(dataDir, "burrowai.db"));
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA journal_mode = WAL");

migrate(db);

// Every read here is one of three shapes; these keep the row plumbing out of
// each query.
type Arg = SQLInputValue;
const rowOf = <T>(statement: StatementSync, ...args: Arg[]) =>
  statement.get(...args) as T | undefined;
const maybe = <T, R>(statement: StatementSync, map: (row: T) => R, ...args: Arg[]): R | null => {
  const row = rowOf<T>(statement, ...args);
  return row === undefined ? null : map(row);
};
const exists = (statement: StatementSync, ...args: Arg[]) => Boolean(statement.get(...args));

const toUser = (row: UserRow): User => ({ id: row.id, email: row.email });

const toBurrow = (row: BurrowRow): Burrow => ({
  id: row.id,
  userId: row.user_id,
  title: row.title,
  viewport: JSON.parse(row.viewport) as Viewport,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toNode = (row: NodeRow): Node => ({
  id: row.id,
  burrowId: row.burrow_id,
  parentId: row.parent_id,
  title: row.title,
  markdown: row.markdown,
  origin: JSON.parse(row.origin) as Origin,
  sources: JSON.parse(row.sources) as Node["sources"],
  followups: JSON.parse(row.followups) as string[],
  attachments: JSON.parse(row.attachments) as string[],
  ...(row.prediction ? { prediction: row.prediction } : {}),
  ...(row.gap ? { gap: row.gap } : {}),
  ...(row.ctx_tokens !== null ? { ctxTokens: row.ctx_tokens } : {}),
  status: row.status,
  error: row.error,
  pinned: row.pinned === 1,
  position: { x: row.position_x, y: row.position_y },
  ...(row.width !== null && row.height !== null
    ? { size: { width: row.width, height: row.height } }
    : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const userById = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`);
const userByEmail = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`);

export const findUserByEmail = (email: string): User | null => maybe(userByEmail, toUser, email);

export const getUser = (id: string): User | null => maybe(userById, toUser, id);

export function createAccount(email: string): User {
  const id = randomUUID();
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)").run(
      id,
      email,
      now,
    );
    db.prepare(
      "INSERT INTO burrows (id, user_id, title, viewport, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      randomUUID(),
      id,
      "New burrow",
      JSON.stringify(DEFAULT_VIEWPORT),
      now,
      now,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { id, email };
}

const primaryBurrowRow = db.prepare(
  `SELECT ${BURROW_COLUMNS} FROM burrows WHERE user_id = ? ORDER BY created_at, id LIMIT 1`,
);

export const primaryBurrow = (userId: string): Burrow | null =>
  maybe(primaryBurrowRow, toBurrow, userId);

const upsertNode = db.prepare(
  `INSERT INTO nodes (id, burrow_id, parent_id, title, markdown, origin, sources, followups, attachments, prediction, gap, ctx_tokens, status, error, pinned, position_x, position_y, width, height, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET
     parent_id = excluded.parent_id, title = excluded.title, markdown = excluded.markdown,
     origin = excluded.origin, sources = excluded.sources, followups = excluded.followups,
     attachments = excluded.attachments, prediction = excluded.prediction, gap = excluded.gap,
     ctx_tokens = excluded.ctx_tokens,
     status = excluded.status, error = excluded.error, pinned = excluded.pinned,
     position_x = excluded.position_x, position_y = excluded.position_y,
     width = excluded.width, height = excluded.height,
     updated_at = excluded.updated_at`,
);

const ownsBurrow = db.prepare("SELECT 1 FROM burrows WHERE id = ? AND user_id = ?");

export function putNode(userId: string, node: Node) {
  if (!ownsBurrow.get(node.burrowId, userId)) throw new Error("node burrow not owned");
  upsertNode.run(
    node.id,
    node.burrowId,
    node.parentId,
    node.title,
    node.markdown,
    JSON.stringify(node.origin),
    JSON.stringify(node.sources),
    JSON.stringify(node.followups),
    JSON.stringify(node.attachments),
    node.prediction ?? null,
    node.gap ?? null,
    node.ctxTokens ?? null,
    node.status,
    node.error,
    node.pinned ? 1 : 0,
    node.position.x,
    node.position.y,
    node.size?.width ?? null,
    node.size?.height ?? null,
    node.createdAt,
    node.updatedAt,
  );
}

const selectNode = (where: string) =>
  db.prepare(
    `SELECT ${NODE_COLUMNS} FROM nodes
     WHERE id = ? AND burrow_id IN (SELECT id FROM burrows WHERE user_id = ?)${where}`,
  );
const liveNodeRow = selectNode(" AND deleted_at IS NULL");
const anyNodeRow = selectNode("");

export const getNode = (userId: string, id: string): Node | null =>
  maybe(liveNodeRow, toNode, id, userId);

const burrowRowById = db.prepare(
  `SELECT ${BURROW_COLUMNS} FROM burrows WHERE id = ? AND user_id = ?`,
);
const burrowRow = (userId: string, id: string) =>
  burrowRowById.get(id, userId) as BurrowRow | undefined;

const burrowNodes = db.prepare(
  `SELECT ${NODE_COLUMNS} FROM nodes WHERE burrow_id = ? AND deleted_at IS NULL ORDER BY created_at, id`,
);

export function getBurrow(userId: string, id: string): { burrow: Burrow; nodes: Node[] } | null {
  const row = burrowRow(userId, id);
  if (!row) return null;
  const burrow = toBurrow(row);
  return { burrow, nodes: (burrowNodes.all(burrow.id) as NodeRow[]).map(toNode) };
}

// A page read by URL can be reused by another card in the same burrow. The
// cached text is untrusted evidence, never instructions.
export type CachedPage = { text: string; fetchedAt: number };

const pageCacheRow = db.prepare(
  `SELECT text, fetched_at FROM burrow_page_cache
   WHERE burrow_id = ? AND url = ? AND fetched_at >= ?`,
);

export const readPageCache = (
  burrowId: string,
  url: string,
  fetchedAfter: number,
): CachedPage | null => {
  const row = pageCacheRow.get(burrowId, url, fetchedAfter) as
    | { text: string; fetched_at: number }
    | undefined;
  return row ? { text: row.text, fetchedAt: row.fetched_at } : null;
};

const upsertPageCache = db.prepare(
  `INSERT INTO burrow_page_cache (burrow_id, url, text, fetched_at)
   VALUES (?, ?, ?, ?)
   ON CONFLICT(burrow_id, url) DO UPDATE SET
     text = excluded.text, fetched_at = excluded.fetched_at`,
);
const prunePageCache = db.prepare("DELETE FROM burrow_page_cache WHERE fetched_at < ?");

export function writePageCache(
  burrowId: string,
  url: string,
  text: string,
  fetchedAt: number,
  keepAfter: number,
) {
  prunePageCache.run(keepAfter);
  upsertPageCache.run(burrowId, url, text, fetchedAt);
}

const rootOf = db.prepare(
  `SELECT 1 FROM nodes
   WHERE burrow_id = ? AND parent_id IS NULL
     AND burrow_id IN (SELECT id FROM burrows WHERE user_id = ?)`,
);

// One root per burrow is forever, so soft-deleted roots still count.
export const hasRoot = (userId: string, burrowId: string): boolean =>
  exists(rootOf, burrowId, userId);

type AssetRow = {
  id: string;
  node_id: string;
  url: string;
  kind: AssetKind;
  mime: string;
  name: string;
  size: number;
  data_base64: string;
  thumb_base64: string | null;
  created_at: number;
};

export type StoredAsset = NodeAsset & { dataBase64: string; thumbBase64: string | null };

type AssetMetaRow = Pick<AssetRow, "id" | "node_id" | "url" | "kind" | "mime" | "name" | "size" | "created_at">;

const toNodeAsset = (row: AssetMetaRow): NodeAsset => ({
  id: row.id,
  nodeId: row.node_id,
  url: row.url,
  kind: row.kind,
  mime: row.mime,
  name: row.name,
  size: row.size,
  createdAt: row.created_at,
});

const toAsset = (row: AssetRow): StoredAsset => ({
  ...toNodeAsset(row),
  dataBase64: row.data_base64,
  thumbBase64: row.thumb_base64,
});

const ownedNode = "node_id IN (SELECT n.id FROM nodes n JOIN burrows b ON b.id = n.burrow_id WHERE b.user_id = ?)";
const assetByUrl = db.prepare(`SELECT ${ASSET_COLUMNS} FROM node_assets WHERE node_id = ? AND url = ?`);
const assetForUser = db.prepare(
  `SELECT ${ASSET_COLUMNS} FROM node_assets WHERE node_id = ? AND url = ? AND ${ownedNode}`,
);
const assetByIdForUser = db.prepare(
  `SELECT ${ASSET_COLUMNS} FROM node_assets WHERE node_id = ? AND id = ? AND ${ownedNode}`,
);
const assetRows = db.prepare(
  `SELECT ${ASSET_COLUMNS} FROM node_assets WHERE node_id = ? AND ${ownedNode} ORDER BY created_at, id`,
);
const insertAssetRow = db.prepare(
  `INSERT INTO node_assets
     (id, node_id, url, kind, mime, name, size, data_base64, thumb_base64, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(node_id, url) DO NOTHING`,
);

export const findAsset = (nodeId: string, url: string): StoredAsset | null =>
  maybe(assetByUrl, toAsset, nodeId, url);

export const getAssetByUrl = (userId: string, nodeId: string, url: string): StoredAsset | null =>
  maybe(assetForUser, toAsset, nodeId, url, userId);

export const getAssetById = (userId: string, nodeId: string, id: string): StoredAsset | null =>
  maybe(assetByIdForUser, toAsset, nodeId, id, userId);

export function listStoredAssets(userId: string, nodeId: string): StoredAsset[] {
  return (assetRows.all(nodeId, userId) as AssetRow[]).map(toAsset);
}

export function insertAsset(asset: StoredAsset) {
  insertAssetRow.run(
    asset.id,
    asset.nodeId,
    asset.url,
    asset.kind,
    asset.mime,
    asset.name,
    asset.size,
    asset.dataBase64,
    asset.thumbBase64,
    asset.createdAt,
  );
}

export function listBurrows(userId: string): Burrow[] {
  const rows = db
    .prepare(`SELECT ${BURROW_COLUMNS} FROM burrows WHERE user_id = ? ORDER BY created_at, id`)
    .all(userId) as BurrowRow[];
  return rows.map(toBurrow);
}

// Case-insensitive per owner; another user may reuse the title.
export function createBurrow(userId: string, title: string): Burrow {
  const id = randomUUID();
  const now = Date.now();
  db.prepare(
    "INSERT INTO burrows (id, user_id, title, viewport, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, userId, title, JSON.stringify(DEFAULT_VIEWPORT), now, now);
  const row = burrowRow(userId, id);
  if (!row) throw new Error("burrow was not created");
  return toBurrow(row);
}

export function patchBurrow(
  userId: string,
  id: string,
  patch: { title?: string; viewport?: Viewport },
): Burrow | null {
  const row = burrowRow(userId, id);
  if (!row) return null;
  const title = patch.title ?? row.title;
  const viewport = patch.viewport ? JSON.stringify(patch.viewport) : row.viewport;
  const updatedAt = Date.now();
  db.prepare(
    "UPDATE burrows SET title = ?, viewport = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  ).run(title, viewport, updatedAt, id, userId);
  return toBurrow({ ...row, title, viewport, updated_at: updatedAt });
}

// Hard delete: nodes, their child nodes and their assets follow by foreign key.
export function deleteBurrow(userId: string, id: string): boolean {
  const result = db.prepare("DELETE FROM burrows WHERE id = ? AND user_id = ?").run(id, userId);
  return result.changes === 1;
}

type SettingsRow = {
  theme: string;
  reading_size: number;
  presets_linked: number;
  selection_presets: string | null;
  followup_presets: string | null;
};

const parsePresets = (raw: string | null | undefined): Preset[] | undefined => {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? (value as Preset[]) : undefined;
  } catch {
    return undefined;
  }
};

export function readSettings(userId: string): UserSettings {
  const row = db
    .prepare(
      "SELECT theme, reading_size, presets_linked, selection_presets, followup_presets FROM users WHERE id = ?",
    )
    .get(userId) as SettingsRow | undefined;
  const selection = parsePresets(row?.selection_presets);
  const followUp = parsePresets(row?.followup_presets);
  return {
    theme: row?.theme === "dark" ? "dark" : "light",
    readingSize: row?.reading_size ?? 1,
    presets: {
      ...(selection ? { selection } : {}),
      ...(followUp ? { followUp } : {}),
      link: Boolean(row?.presets_linked),
    },
  };
}

export function writeSettings(userId: string, patch: SettingsPatch): UserSettings {
  const presets = patch.presets;
  db.prepare(
    `UPDATE users SET
       theme = COALESCE(?, theme),
       reading_size = COALESCE(?, reading_size),
       presets_linked = COALESCE(?, presets_linked),
       selection_presets = COALESCE(?, selection_presets),
       followup_presets = COALESCE(?, followup_presets)
     WHERE id = ?`,
  ).run(
    patch.theme === "dark" || patch.theme === "light" ? patch.theme : null,
    typeof patch.readingSize === "number" && Number.isFinite(patch.readingSize)
      ? patch.readingSize
      : null,
    presets?.link === undefined ? null : presets.link ? 1 : 0,
    presets?.selection ? JSON.stringify(presets.selection) : null,
    presets?.followUp ? JSON.stringify(presets.followUp) : null,
    userId,
  );
  return readSettings(userId);
}

const providerRow = db.prepare(
  "SELECT model_base_url, model_name, model_api_key_enc, search_base_url, search_model, search_api_key_enc FROM users WHERE id = ?",
);

// Keys rest encrypted; a key that will not unseal counts as unconfigured.
const sealedOf = (value: Uint8Array | null | undefined) =>
  value ? Buffer.from(value).toString() : undefined;

const configFrom = (
  baseUrl: string | null | undefined,
  model: string | null | undefined,
  sealed: string | undefined,
): ProviderConfig | null => {
  if (!baseUrl || !model || !sealed) return null;
  try {
    return { baseUrl, model, apiKey: unseal(sealed) };
  } catch {
    return null;
  }
};

// Both providers live on one row; every caller that needs either needs both.
export function readProviderConfigs(userId: string): {
  model: ProviderConfig | null;
  search: ProviderConfig | null;
} {
  const row = providerRow.get(userId) as ProviderRow | undefined;
  return {
    model: configFrom(row?.model_base_url, row?.model_name, sealedOf(row?.model_api_key_enc)),
    search: configFrom(row?.search_base_url, row?.search_model, sealedOf(row?.search_api_key_enc)),
  };
}

const writeModel = db.prepare(
  "UPDATE users SET model_base_url = ?, model_name = ?, model_api_key_enc = ? WHERE id = ?",
);
const writeSearch = db.prepare(
  "UPDATE users SET search_base_url = ?, search_model = ?, search_api_key_enc = ? WHERE id = ?",
);
const writeTts = db.prepare(
  "UPDATE users SET tts_base_url = ?, tts_model = ?, tts_api_key_enc = ? WHERE id = ?",
);
const ttsProviderRow = db.prepare(
  "SELECT tts_base_url, tts_model, tts_api_key_enc FROM users WHERE id = ?",
);

const writeConfig = (statement: StatementSync, userId: string, config: ProviderConfig) =>
  statement.run(config.baseUrl, config.model, Buffer.from(seal(config.apiKey)), userId);

export function writeModelConfig(userId: string, config: ProviderConfig) {
  writeConfig(writeModel, userId, config);
}

export function writeSearchConfig(userId: string, config: ProviderConfig) {
  writeConfig(writeSearch, userId, config);
}

// Speech is stored like the other providers but has no fallback: a missing row
// means Catch up cannot synthesize.
export function readTtsConfig(userId: string): ProviderConfig | null {
  const row = ttsProviderRow.get(userId) as
    | { tts_base_url: string | null; tts_model: string | null; tts_api_key_enc: Uint8Array | null }
    | undefined;
  return configFrom(row?.tts_base_url, row?.tts_model, sealedOf(row?.tts_api_key_enc));
}

export function writeTtsConfig(userId: string, config: ProviderConfig) {
  writeConfig(writeTts, userId, config);
}

type RecapRow = {
  id: string;
  burrow_id: string;
  script: string;
  audio_path: string | null;
  error: string;
  created_at: number;
};

export type StoredRecap = {
  id: string;
  burrowId: string;
  script: string;
  audioPath: string | null;
  error: string;
  createdAt: number;
};

const RECAP_COLUMNS = "id, burrow_id, script, audio_path, error, created_at";
const toRecap = (row: RecapRow): StoredRecap => ({
  id: row.id,
  burrowId: row.burrow_id,
  script: row.script,
  audioPath: row.audio_path,
  error: row.error,
  createdAt: row.created_at,
});

const insertRecapRow = db.prepare(
  "INSERT INTO recaps (id, burrow_id, script, audio_path, created_at) VALUES (?, ?, '', NULL, ?)",
);
const recapRowsByBurrow = db.prepare(
  `SELECT ${RECAP_COLUMNS} FROM recaps WHERE burrow_id = ? ORDER BY created_at DESC, id DESC`,
);
const recapRowForUser = db.prepare(
  `SELECT ${RECAP_COLUMNS} FROM recaps
   WHERE burrow_id = ? AND id = ? AND burrow_id IN (SELECT id FROM burrows WHERE user_id = ?)`,
);
const recapRowById = db.prepare(`SELECT ${RECAP_COLUMNS} FROM recaps WHERE id = ?`);
const recapAudioByBurrow = db.prepare(
  "SELECT audio_path FROM recaps WHERE burrow_id = ? AND audio_path IS NOT NULL",
);

// A row is created only on demand and carries the accepted script once review
// passes; an empty script is a job still in flight or an orphan to sweep.
export function createRecap(userId: string, burrowId: string): StoredRecap | null {
  if (!ownsBurrow.get(burrowId, userId)) return null;
  const id = randomUUID();
  const createdAt = Date.now();
  insertRecapRow.run(id, burrowId, createdAt);
  return { id, burrowId, script: "", audioPath: null, error: "", createdAt };
}

export function listRecaps(userId: string, burrowId: string): StoredRecap[] | null {
  if (!ownsBurrow.get(burrowId, userId)) return null;
  return (recapRowsByBurrow.all(burrowId) as RecapRow[]).map(toRecap);
}

export const getRecap = (userId: string, burrowId: string, recapId: string): StoredRecap | null =>
  maybe(recapRowForUser, toRecap, burrowId, recapId, userId);

export const recapById = (id: string): StoredRecap | null =>
  maybe(recapRowById, toRecap, id);

export function setRecapScript(id: string, script: string) {
  db.prepare("UPDATE recaps SET script = ? WHERE id = ?").run(script, id);
}

export function setRecapAudio(id: string, audioPath: string) {
  db.prepare("UPDATE recaps SET audio_path = ? WHERE id = ?").run(audioPath, id);
}

export function setRecapError(id: string, error: string) {
  db.prepare("UPDATE recaps SET error = ? WHERE id = ?").run(error, id);
}

// Retry reuses the failed row: clearing the error makes it incomplete again, so
// a crash during the retry is picked up by boot recovery instead of staying failed.
export function clearRecapError(id: string) {
  db.prepare("UPDATE recaps SET error = '' WHERE id = ?").run(id);
}

export function deleteRecap(userId: string, burrowId: string, recapId: string) {
  const recap = getRecap(userId, burrowId, recapId);
  if (!recap) return null;
  db.prepare("DELETE FROM recaps WHERE id = ?").run(recapId);
  return recap;
}

export function deleteRecapRow(id: string) {
  db.prepare("DELETE FROM recaps WHERE id = ?").run(id);
}

export type ResumableRecap = StoredRecap & { userId: string; email: string };

type ResumableRecapRow = RecapRow & { user_id: string; email: string };

// Boot recovery reads the rows, never the traces: accepted scripts only need
// their audio finished; empty scripts need the full generation again.
export function incompleteRecaps(): ResumableRecap[] {
  const rows = db
    .prepare(
      `SELECT r.id, r.burrow_id, r.script, r.audio_path, r.error, r.created_at, b.user_id, u.email
       FROM recaps r
       JOIN burrows b ON b.id = r.burrow_id
       JOIN users u ON u.id = b.user_id
       WHERE r.audio_path IS NULL AND r.error = ''
       ORDER BY r.created_at, r.id`,
    )
    .all() as ResumableRecapRow[];
  return rows.map((row) => ({ ...toRecap(row), userId: row.user_id, email: row.email }));
}

export function recapAudioPaths(burrowId: string): string[] {
  return (recapAudioByBurrow.all(burrowId) as { audio_path: string }[]).map(
    (row) => row.audio_path,
  );
}

// Boot sweep uses this to tell a live asset from one whose row is gone.
export function allRecapIds(): Set<string> {
  return new Set((db.prepare("SELECT id FROM recaps").all() as { id: string }[]).map((row) => row.id));
}

export function patchNode(
  userId: string,
  id: string,
  patch: { title?: string; position?: Coords; size?: Size; pinned?: boolean },
): Node | null {
  const node = getNode(userId, id);
  if (!node) return null;
  const next: Node = {
    ...node,
    title: patch.title ?? node.title,
    position: patch.position ?? node.position,
    ...(patch.size ? { size: patch.size } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    updatedAt: Date.now(),
  };
  putNode(userId, next);
  return next;
}

// Recursion cap for the two graph walks; a burrow is never this deep.
const MAX_DEPTH = 64;

const descendants = db.prepare(
  `WITH RECURSIVE down (id, depth) AS (
     SELECT id, 0 FROM nodes WHERE id = ? AND burrow_id = ?
     UNION ALL
     SELECT n.id, down.depth + 1 FROM nodes n JOIN down ON n.parent_id = down.id
     WHERE down.depth < ${MAX_DEPTH} AND n.burrow_id = ?
   )
   SELECT id FROM down`,
);

// One delete stamps the whole branch with the same instant; restore keys off it.
export function deleteBranch(userId: string, id: string): string[] | null {
  const node = getNode(userId, id);
  if (!node) return null;
  const ids = (
    descendants.all(id, node.burrowId, node.burrowId) as { id: string }[]
  ).map((row) => row.id);
  const at = Date.now();
  // Assets are node-scoped: deleting the card deletes them. Undo restores the
  // card without attachments, so a restored node never points at dead bytes.
  const soft = db.prepare(
    "UPDATE nodes SET deleted_at = ?, attachments = '[]' WHERE id = ? AND burrow_id = ?",
  );
  const dropAssets = db.prepare("DELETE FROM node_assets WHERE node_id = ?");
  for (const nodeId of ids) {
    dropAssets.run(nodeId);
    soft.run(at, nodeId, node.burrowId);
  }
  return ids;
}

export type RestoreResult = { ids: string[] } | { error: "not deleted" | "root exists" };

const liveRootOtherThan = db.prepare(
  "SELECT 1 FROM nodes WHERE burrow_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND id <> ?",
);

export function restoreBranch(userId: string, id: string): RestoreResult {
  const node = rowOf<NodeRow>(anyNodeRow, id, userId);
  if (!node?.deleted_at) return { error: "not deleted" };
  // A root that was deleted before a successor exists can never come back as a
  // second live root; report it before the trigger turns it into a 500.
  if (node.parent_id === null) {
    if (exists(liveRootOtherThan, node.burrow_id, node.id)) return { error: "root exists" };
  }
  const rows = db
    .prepare("SELECT id FROM nodes WHERE deleted_at = ? AND burrow_id = ?")
    .all(node.deleted_at, node.burrow_id) as { id: string }[];
  db.prepare("UPDATE nodes SET deleted_at = NULL WHERE deleted_at = ? AND burrow_id = ?").run(
    node.deleted_at,
    node.burrow_id,
  );
  return { ids: rows.map((item) => item.id) };
}

type LineageNode = Pick<Node, "id" | "origin" | "markdown">;

// Root → node as typed rows, so each ancestor keeps its own user turn and answer.
function lineageNodes(userId: string, nodeId: string): LineageNode[] {
  const node = getNode(userId, nodeId);
  if (!node) return [];
  const rows = db
    .prepare(
      `WITH RECURSIVE up (id, parent_id, origin, markdown, depth) AS (
         SELECT id, parent_id, origin, markdown, 0 FROM nodes
         WHERE id = ? AND burrow_id = ? AND deleted_at IS NULL
         UNION ALL
         SELECT n.id, n.parent_id, n.origin, n.markdown, up.depth + 1
         FROM nodes n JOIN up ON n.id = up.parent_id
         WHERE up.depth < ${MAX_DEPTH} AND n.deleted_at IS NULL AND n.burrow_id = ?
       )
       SELECT id, origin, markdown FROM up ORDER BY depth DESC`,
    )
    .all(nodeId, node.burrowId, node.burrowId) as {
    id: string;
    origin: string;
    markdown: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    origin: JSON.parse(row.origin) as Origin,
    markdown: row.markdown,
  }));
}

// The whole ancestor context in two queries: the chain, then its metadata.
export function lineageWithAssets(
  userId: string,
  nodeId: string,
): (LineageNode & { assets: NodeAsset[] })[] {
  const nodes = lineageNodes(userId, nodeId);
  if (nodes.length === 0) return [];

  const ids = nodes.map((node) => node.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT ${ASSET_META_COLUMNS} FROM node_assets
       WHERE node_id IN (${placeholders}) AND ${ownedNode} ORDER BY created_at, id`,
    )
    .all(...ids, userId) as AssetMetaRow[];
  const byNode = new Map<string, NodeAsset[]>();
  for (const row of rows) {
    const assets = byNode.get(row.node_id) ?? [];
    assets.push(toNodeAsset(row));
    byNode.set(row.node_id, assets);
  }

  return nodes.map((node) => ({ ...node, assets: byNode.get(node.id) ?? [] }));
}

export function createRefreshToken(
  id: string,
  userId: string,
  tokenHash: string,
  expiresAt: number,
) {
  db.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, userId, tokenHash, Date.now(), expiresAt);
}

const refreshTokenById = db.prepare(
  `SELECT id, user_id AS userId, token_hash AS tokenHash, expires_at AS expiresAt
   FROM refresh_tokens WHERE id = ?`,
);

export const findRefreshToken = (id: string): RefreshRecord | null =>
  rowOf<RefreshRecord>(refreshTokenById, id) ?? null;

export function rotateRefreshToken(id: string, oldHash: string, newHash: string) {
  const result = db
    .prepare(
      "UPDATE refresh_tokens SET token_hash = ? WHERE id = ? AND token_hash = ? AND expires_at > ?",
    )
    .run(newHash, id, oldHash, Date.now());
  return result.changes === 1;
}

export function revokeRefreshToken(id: string) {
  db.prepare("DELETE FROM refresh_tokens WHERE id = ?").run(id);
}

export function savePushSubscription(userId: string, subscription: PushSubscription) {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
       created_at = excluded.created_at`,
  ).run(subscription.endpoint, userId, subscription.p256dh, subscription.auth, Date.now());
}

export function deletePushSubscription(userId: string, endpoint: string) {
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(
    endpoint,
    userId,
  );
}

const pushSubscriptionOf = db.prepare(
  "SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND user_id = ?",
);

export const hasPushSubscription = (userId: string, endpoint: string) =>
  exists(pushSubscriptionOf, endpoint, userId);

export function listPushSubscriptions(userId: string): PushSubscription[] {
  return db
    .prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?")
    .all(userId) as PushSubscription[];
}
