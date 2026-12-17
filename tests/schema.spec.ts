import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../apps/api/src/migrate.ts";

const MIGRATIONS = fileURLToPath(new URL("../db/migrations/", import.meta.url));

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "burrowai-schema-"));
  const db = new DatabaseSync(join(dir, "burrowai.db"));
  db.exec("PRAGMA foreign_keys = ON");
  return db;
};

const fresh = () => {
  const db = temp();
  migrate(db);
  return db;
};

const seed = (db: DatabaseSync) => {
  const now = Date.now();
  db.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)").run("u", "u@x", now);
  const burrow = db.prepare(
    "INSERT INTO burrows (id, user_id, title, viewport, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  burrow.run("b1", "u", "One", "{}", now, now);
  burrow.run("b2", "u", "Two", "{}", now, now);
};

const insert = (db: DatabaseSync) =>
  db.prepare(
    "INSERT INTO nodes (id, burrow_id, parent_id, title, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );

// Mirrors putNode: the same row is upserted on every save.
const upsert = (db: DatabaseSync) =>
  db.prepare(
    `INSERT INTO nodes (id, burrow_id, parent_id, title, origin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET parent_id = excluded.parent_id, title = excluded.title`,
  );

test("one new root per burrow, but existing rows still save", () => {
  const db = fresh();
  seed(db);
  const node = insert(db);
  node.run("r1", "b1", null, "root", "{}", 1, 1);
  node.run("r2", "b2", null, "other root", "{}", 1, 1);

  expect(() => node.run("r3", "b1", null, "second root", "{}", 2, 2)).toThrow(
    /already has a root/,
  );
  expect(() =>
    upsert(db).run("r1", "b1", null, "root renamed", "{}", 1, 2),
  ).not.toThrow();
  db.close();
});

test("a child stays in its parent's burrow and never moves", () => {
  const db = fresh();
  seed(db);
  const node = insert(db);
  node.run("r1", "b1", null, "root", "{}", 1, 1);
  node.run("c1", "b1", "r1", "child", "{}", 2, 2);

  expect(() => node.run("c2", "b2", "r1", "cross", "{}", 3, 3)).toThrow(/same burrow/);
  expect(() => db.prepare("UPDATE nodes SET burrow_id = 'b2' WHERE id = 'c1'").run()).toThrow(
    /move between burrows/,
  );
  expect(() => db.prepare("UPDATE nodes SET parent_id = 'c1' WHERE id = 'c1'").run()).toThrow(
    /own parent/,
  );
  db.close();
});

test("guardrails install over a legacy database without deleting its roots", () => {
  const db = temp();
  db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  db.exec(readFileSync(join(MIGRATIONS, "001_init.sql"), "utf8"));
  db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
    "001_init.sql",
    Date.now(),
  );
  seed(db);
  const node = insert(db);
  node.run("live", "b1", null, "live root", "{}", 10, 10);
  node.run("deleted", "b1", null, "deleted root", "{}", 20, 20);
  db.prepare("UPDATE nodes SET deleted_at = 30 WHERE id = 'deleted'").run();

  // The migration only adds guardrails; the one-off cleanup is separate.
  migrate(db);
  expect(
    (db.prepare("SELECT id FROM nodes WHERE parent_id IS NULL ORDER BY id").all() as {
      id: string;
    }[]).map((row) => row.id),
  ).toEqual(["deleted", "live"]);

  expect(() => db.prepare("UPDATE nodes SET deleted_at = NULL WHERE id = 'deleted'").run()).toThrow(
    /already has a root/,
  );
  expect(() =>
    upsert(db).run("live", "b1", null, "live renamed", "{}", 10, 11),
  ).not.toThrow();
  db.close();
});

test("burrow page cache is keyed by burrow and url, and dies with its burrow", () => {
  const db = fresh();
  seed(db);
  const page = db.prepare(
    "INSERT INTO burrow_page_cache (burrow_id, url, text, fetched_at) VALUES (?, ?, ?, ?)",
  );
  page.run("b1", "https://example.com/page", "first", 1);
  expect(() => page.run("b1", "https://example.com/page", "second", 2)).toThrow(/UNIQUE/);
  // The same URL is independent in another burrow.
  page.run("b2", "https://example.com/page", "second", 2);
  db.prepare("DELETE FROM burrows WHERE id = 'b1'").run();
  expect(db.prepare("SELECT burrow_id, url FROM burrow_page_cache").all()).toEqual([
    { burrow_id: "b2", url: "https://example.com/page" },
  ]);
  db.close();
});

test("data invariants hold for direct writes", () => {
  const db = fresh();
  seed(db);
  const node = insert(db);
  node.run("r1", "b1", null, "root", "{}", 1, 1);

  expect(() => node.run("blank", "b1", "r1", " ", "{}", 2, 2)).toThrow(/title is blank/);
  expect(() => db.prepare("UPDATE nodes SET status = 'weird' WHERE id = 'r1'").run()).toThrow(
    /invalid node status/,
  );
  expect(() => db.prepare("UPDATE nodes SET width = 0, height = 10 WHERE id = 'r1'").run()).toThrow(
    /invalid node size/,
  );
  expect(() =>
    db.prepare("UPDATE nodes SET position_x = 'left' WHERE id = 'r1'").run(),
  ).toThrow(/invalid node position/);
  expect(() => db.prepare("UPDATE nodes SET origin = 'nope' WHERE id = 'r1'").run()).toThrow(
    /invalid node origin/,
  );
  expect(() => db.prepare("UPDATE nodes SET sources = 'nope' WHERE id = 'r1'").run()).toThrow(
    /invalid node json/,
  );
  expect(() => db.prepare("UPDATE burrows SET title = '' WHERE id = 'b1'").run()).toThrow(
    /burrow title is blank/,
  );
  expect(() => db.prepare("UPDATE burrows SET viewport = 'nope' WHERE id = 'b1'").run()).toThrow(
    /invalid burrow viewport/,
  );
  expect(() => db.prepare("UPDATE users SET theme = 'blue' WHERE id = 'u'").run()).toThrow(
    /invalid theme/,
  );
  expect(() => db.prepare("UPDATE users SET reading_size = 2 WHERE id = 'u'").run()).toThrow(
    /invalid reading size/,
  );
  expect(() =>
    db.prepare("UPDATE users SET selection_presets = 'nope' WHERE id = 'u'").run(),
  ).toThrow(/invalid presets/);
  expect(() =>
    db
      .prepare(
        "INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("http://x", "u", "p", "a", 1),
  ).toThrow(/https/);
  expect(() =>
    db
      .prepare(
        `INSERT INTO node_assets
           (id, node_id, url, kind, mime, name, size, data_base64, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("a1", "r1", "u", "video", "video/mp4", "x", 1, "", 1),
  ).toThrow(/invalid asset/);
  db.close();
});
