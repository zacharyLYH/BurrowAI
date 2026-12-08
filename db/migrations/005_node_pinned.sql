-- A pinned card is purely presentational; the default keeps old rows unpinned.
ALTER TABLE nodes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
