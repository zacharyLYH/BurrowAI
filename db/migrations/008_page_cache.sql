-- Pages the agent has read by URL, scoped to one burrow. A later card or
-- revision can reuse the text without paying the search provider again.
CREATE TABLE IF NOT EXISTS burrow_page_cache (
  burrow_id TEXT NOT NULL REFERENCES burrows(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  text TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (burrow_id, url)
);

CREATE INDEX IF NOT EXISTS burrow_page_cache_by_age ON burrow_page_cache(fetched_at);
