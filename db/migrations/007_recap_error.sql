-- A failed generation keeps its row and its reason. "No row" must mean the
-- user never asked, never that a generation was attempted and failed.
ALTER TABLE recaps ADD COLUMN error TEXT NOT NULL DEFAULT '';
