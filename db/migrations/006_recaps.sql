-- Speech is a per-user provider like model and search: endpoint, model, key.
ALTER TABLE users ADD COLUMN tts_base_url TEXT;
ALTER TABLE users ADD COLUMN tts_model TEXT;
ALTER TABLE users ADD COLUMN tts_api_key_enc BLOB;

-- Many recaps per burrow; audio lives on disk, never in SQLite.
CREATE TABLE IF NOT EXISTS recaps (
  id TEXT PRIMARY KEY,
  burrow_id TEXT NOT NULL REFERENCES burrows(id) ON DELETE CASCADE,
  script TEXT NOT NULL DEFAULT '',
  audio_path TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS recaps_by_burrow ON recaps(burrow_id, created_at DESC);
