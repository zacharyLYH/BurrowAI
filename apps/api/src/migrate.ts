import { readdirSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const migrations = fileURLToPath(new URL("../../../db/migrations/", import.meta.url));

// Files are the source of truth for the schema. The ledger records what has run,
// so an additive file (ALTER TABLE) is safe on every boot.
export function migrate(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const applied = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?");
  const record = db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)");
  for (const file of readdirSync(migrations).sort()) {
    if (applied.get(file)) continue;
    db.exec(readFileSync(`${migrations}${file}`, "utf8"));
    record.run(file, Date.now());
  }
}
