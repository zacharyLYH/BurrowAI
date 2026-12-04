-- One root per burrow, and every child stays in its parent's burrow.

-- A genuine new root is refused when the burrow already has one. An upsert of
-- an existing row is left alone (the row already exists).
CREATE TRIGGER IF NOT EXISTS nodes_one_root_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NEW.parent_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM nodes WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'burrow already has a root')
  WHERE EXISTS (
    SELECT 1 FROM nodes WHERE burrow_id = NEW.burrow_id AND parent_id IS NULL
  );
END;

-- Promoting an existing card to root must not create a second root.
CREATE TRIGGER IF NOT EXISTS nodes_one_root_promote
BEFORE UPDATE OF parent_id ON nodes
FOR EACH ROW
WHEN NEW.parent_id IS NULL AND OLD.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'burrow already has a root')
  WHERE EXISTS (
    SELECT 1 FROM nodes
    WHERE burrow_id = NEW.burrow_id AND parent_id IS NULL AND id <> NEW.id
  );
END;

-- Restoring a deleted root must not create a second live root.
CREATE TRIGGER IF NOT EXISTS nodes_one_root_restore
BEFORE UPDATE OF deleted_at ON nodes
FOR EACH ROW
WHEN NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL AND NEW.parent_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'burrow already has a root')
  WHERE EXISTS (
    SELECT 1 FROM nodes
    WHERE burrow_id = NEW.burrow_id AND parent_id IS NULL AND deleted_at IS NULL AND id <> NEW.id
  );
END;

-- A card can never be its own parent.
CREATE TRIGGER IF NOT EXISTS nodes_no_self_parent_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NEW.parent_id = NEW.id
BEGIN
  SELECT RAISE(ABORT, 'node cannot be its own parent');
END;

CREATE TRIGGER IF NOT EXISTS nodes_no_self_parent_update
BEFORE UPDATE OF parent_id ON nodes
FOR EACH ROW
WHEN NEW.parent_id = NEW.id
BEGIN
  SELECT RAISE(ABORT, 'node cannot be its own parent');
END;

-- A child lives in the same burrow as its parent.
CREATE TRIGGER IF NOT EXISTS nodes_parent_same_burrow_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'parent must be in the same burrow')
  WHERE NOT EXISTS (
    SELECT 1 FROM nodes
    WHERE id = NEW.parent_id AND burrow_id = NEW.burrow_id
  );
END;

CREATE TRIGGER IF NOT EXISTS nodes_parent_same_burrow_update
BEFORE UPDATE OF parent_id, burrow_id ON nodes
FOR EACH ROW
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'parent must be in the same burrow')
  WHERE NOT EXISTS (
    SELECT 1 FROM nodes
    WHERE id = NEW.parent_id AND burrow_id = NEW.burrow_id
  );
END;

-- Moving a card between burrows is not a supported operation.
CREATE TRIGGER IF NOT EXISTS nodes_burrow_immutable
BEFORE UPDATE OF burrow_id ON nodes
FOR EACH ROW
WHEN NEW.burrow_id <> OLD.burrow_id
BEGIN
  SELECT RAISE(ABORT, 'node cannot move between burrows');
END;
