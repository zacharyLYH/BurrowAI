import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../apps/api/src/migrate.ts";
import { seal } from "../apps/api/src/secrets.ts";
import { demoCredentials, fixtureBurrow, fixtureBurrows, fixtureNodes } from "./fixtures.ts";
import { MOCK_API_KEY, MOCK_PROVIDER_URL } from "./mock-provider.ts";
import { MOCK_TTS_KEY, MOCK_TTS_URL } from "./mock-tts.ts";

// Every browser-facing spec runs against the HTTP mock, never a fake in the API.
const mockKey = Buffer.from(seal(MOCK_API_KEY));
const mockTtsKey = Buffer.from(seal(MOCK_TTS_KEY));

export function seedDemo(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "burrowai.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  db.exec("DELETE FROM traces");

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO users (id, email, created_at, model_base_url, model_name, model_api_key_enc,
         tts_base_url, tts_model, tts_api_key_enc)
       VALUES (?, ?, ?, ?, 'mock/chat', ?, ?, 'kokoro', ?)
       ON CONFLICT(id) DO UPDATE SET
         email = excluded.email, model_base_url = excluded.model_base_url,
         model_name = excluded.model_name, model_api_key_enc = excluded.model_api_key_enc,
         search_base_url = NULL, search_model = NULL, search_api_key_enc = NULL,
         tts_base_url = excluded.tts_base_url, tts_model = excluded.tts_model,
         tts_api_key_enc = excluded.tts_api_key_enc,
         theme = 'light', reading_size = 1, presets_linked = 0,
         selection_presets = NULL, followup_presets = NULL`,
    ).run(
      fixtureBurrow.userId,
      demoCredentials.email,
      fixtureBurrow.createdAt,
      MOCK_PROVIDER_URL,
      mockKey,
      MOCK_TTS_URL,
      mockTtsKey,
    );
    // Fixtures are the only burrows: stale rows and their nodes cascade away.
    db.prepare("DELETE FROM burrows WHERE user_id = ?").run(fixtureBurrow.userId);
    const insertBurrow = db.prepare(
      `INSERT INTO burrows (id, user_id, title, viewport, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const burrow of fixtureBurrows) {
      insertBurrow.run(
        burrow.id,
        burrow.userId,
        burrow.title,
        JSON.stringify(burrow.viewport),
        burrow.createdAt,
        burrow.updatedAt,
      );
    }
    db.prepare("DELETE FROM refresh_tokens WHERE user_id = ?").run(fixtureBurrow.userId);
    db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").run(fixtureBurrow.userId);

    const insert = db.prepare(
      `INSERT INTO nodes
         (id, burrow_id, parent_id, title, markdown, origin, sources, followups, attachments,
          ctx_tokens, status, error, position_x, position_y, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const node of fixtureNodes) {
      insert.run(
        node.id,
        node.burrowId,
        node.parentId,
        node.title,
        node.markdown,
        JSON.stringify(node.origin),
        JSON.stringify(node.sources),
        JSON.stringify(node.followups),
        JSON.stringify(node.attachments),
        node.ctxTokens ?? null,
        node.status,
        node.error,
        node.position.x,
        node.position.y,
        node.createdAt,
        node.updatedAt,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}
