-- Data invariants shared with the API validators. The API answers with a clean
-- 400 first; these triggers keep a direct write from corrupting the store.

CREATE TRIGGER IF NOT EXISTS nodes_status_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NEW.status NOT IN ('pending', 'answered', 'stopped', 'failed')
BEGIN
  SELECT RAISE(ABORT, 'invalid node status');
END;

CREATE TRIGGER IF NOT EXISTS nodes_status_update
BEFORE UPDATE OF status ON nodes
FOR EACH ROW
WHEN NEW.status NOT IN ('pending', 'answered', 'stopped', 'failed')
BEGIN
  SELECT RAISE(ABORT, 'invalid node status');
END;

CREATE TRIGGER IF NOT EXISTS nodes_title_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN length(trim(NEW.title)) = 0
BEGIN
  SELECT RAISE(ABORT, 'node title is blank');
END;

CREATE TRIGGER IF NOT EXISTS nodes_title_update
BEFORE UPDATE OF title ON nodes
FOR EACH ROW
WHEN length(trim(NEW.title)) = 0
BEGIN
  SELECT RAISE(ABORT, 'node title is blank');
END;

CREATE TRIGGER IF NOT EXISTS nodes_position_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN typeof(NEW.position_x) NOT IN ('integer', 'real')
  OR typeof(NEW.position_y) NOT IN ('integer', 'real')
BEGIN
  SELECT RAISE(ABORT, 'invalid node position');
END;

CREATE TRIGGER IF NOT EXISTS nodes_position_update
BEFORE UPDATE OF position_x, position_y ON nodes
FOR EACH ROW
WHEN typeof(NEW.position_x) NOT IN ('integer', 'real')
  OR typeof(NEW.position_y) NOT IN ('integer', 'real')
BEGIN
  SELECT RAISE(ABORT, 'invalid node position');
END;

CREATE TRIGGER IF NOT EXISTS nodes_size_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN (NEW.width IS NOT NULL AND NEW.width <= 0)
  OR (NEW.height IS NOT NULL AND NEW.height <= 0)
BEGIN
  SELECT RAISE(ABORT, 'invalid node size');
END;

CREATE TRIGGER IF NOT EXISTS nodes_size_update
BEFORE UPDATE OF width, height ON nodes
FOR EACH ROW
WHEN (NEW.width IS NOT NULL AND NEW.width <= 0)
  OR (NEW.height IS NOT NULL AND NEW.height <= 0)
BEGIN
  SELECT RAISE(ABORT, 'invalid node size');
END;

CREATE TRIGGER IF NOT EXISTS nodes_origin_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NOT json_valid(NEW.origin)
BEGIN
  SELECT RAISE(ABORT, 'invalid node origin');
END;

CREATE TRIGGER IF NOT EXISTS nodes_origin_update
BEFORE UPDATE OF origin ON nodes
FOR EACH ROW
WHEN NOT json_valid(NEW.origin)
BEGIN
  SELECT RAISE(ABORT, 'invalid node origin');
END;

CREATE TRIGGER IF NOT EXISTS nodes_json_insert
BEFORE INSERT ON nodes
FOR EACH ROW
WHEN NOT json_valid(NEW.sources)
  OR NOT json_valid(NEW.followups)
  OR NOT json_valid(NEW.attachments)
BEGIN
  SELECT RAISE(ABORT, 'invalid node json');
END;

CREATE TRIGGER IF NOT EXISTS nodes_json_update
BEFORE UPDATE OF sources, followups, attachments ON nodes
FOR EACH ROW
WHEN NOT json_valid(NEW.sources)
  OR NOT json_valid(NEW.followups)
  OR NOT json_valid(NEW.attachments)
BEGIN
  SELECT RAISE(ABORT, 'invalid node json');
END;

CREATE TRIGGER IF NOT EXISTS burrows_title_insert
BEFORE INSERT ON burrows
FOR EACH ROW
WHEN length(trim(NEW.title)) = 0
BEGIN
  SELECT RAISE(ABORT, 'burrow title is blank');
END;

CREATE TRIGGER IF NOT EXISTS burrows_title_update
BEFORE UPDATE OF title ON burrows
FOR EACH ROW
WHEN length(trim(NEW.title)) = 0
BEGIN
  SELECT RAISE(ABORT, 'burrow title is blank');
END;

CREATE TRIGGER IF NOT EXISTS burrows_viewport_insert
BEFORE INSERT ON burrows
FOR EACH ROW
WHEN NOT json_valid(NEW.viewport)
BEGIN
  SELECT RAISE(ABORT, 'invalid burrow viewport');
END;

CREATE TRIGGER IF NOT EXISTS burrows_viewport_update
BEFORE UPDATE OF viewport ON burrows
FOR EACH ROW
WHEN NOT json_valid(NEW.viewport)
BEGIN
  SELECT RAISE(ABORT, 'invalid burrow viewport');
END;

CREATE TRIGGER IF NOT EXISTS users_theme_insert
BEFORE INSERT ON users
FOR EACH ROW
WHEN NEW.theme NOT IN ('light', 'dark')
BEGIN
  SELECT RAISE(ABORT, 'invalid theme');
END;

CREATE TRIGGER IF NOT EXISTS users_theme_update
BEFORE UPDATE OF theme ON users
FOR EACH ROW
WHEN NEW.theme NOT IN ('light', 'dark')
BEGIN
  SELECT RAISE(ABORT, 'invalid theme');
END;

CREATE TRIGGER IF NOT EXISTS users_reading_size_insert
BEFORE INSERT ON users
FOR EACH ROW
WHEN NEW.reading_size < 0.8 OR NEW.reading_size > 1.4
BEGIN
  SELECT RAISE(ABORT, 'invalid reading size');
END;

CREATE TRIGGER IF NOT EXISTS users_reading_size_update
BEFORE UPDATE OF reading_size ON users
FOR EACH ROW
WHEN NEW.reading_size < 0.8 OR NEW.reading_size > 1.4
BEGIN
  SELECT RAISE(ABORT, 'invalid reading size');
END;

CREATE TRIGGER IF NOT EXISTS users_presets_insert
BEFORE INSERT ON users
FOR EACH ROW
WHEN (NEW.selection_presets IS NOT NULL AND NOT json_valid(NEW.selection_presets))
  OR (NEW.followup_presets IS NOT NULL AND NOT json_valid(NEW.followup_presets))
BEGIN
  SELECT RAISE(ABORT, 'invalid presets');
END;

CREATE TRIGGER IF NOT EXISTS users_presets_update
BEFORE UPDATE OF selection_presets, followup_presets ON users
FOR EACH ROW
WHEN (NEW.selection_presets IS NOT NULL AND NOT json_valid(NEW.selection_presets))
  OR (NEW.followup_presets IS NOT NULL AND NOT json_valid(NEW.followup_presets))
BEGIN
  SELECT RAISE(ABORT, 'invalid presets');
END;

CREATE TRIGGER IF NOT EXISTS push_endpoint_insert
BEFORE INSERT ON push_subscriptions
FOR EACH ROW
WHEN NEW.endpoint NOT LIKE 'https://%'
BEGIN
  SELECT RAISE(ABORT, 'push endpoint must use https');
END;

CREATE TRIGGER IF NOT EXISTS push_endpoint_update
BEFORE UPDATE OF endpoint ON push_subscriptions
FOR EACH ROW
WHEN NEW.endpoint NOT LIKE 'https://%'
BEGIN
  SELECT RAISE(ABORT, 'push endpoint must use https');
END;

CREATE TRIGGER IF NOT EXISTS node_assets_insert
BEFORE INSERT ON node_assets
FOR EACH ROW
WHEN NEW.kind NOT IN ('image', 'pdf')
  OR NEW.size <= 0
  OR length(trim(NEW.url)) = 0
  OR length(trim(NEW.mime)) = 0
BEGIN
  SELECT RAISE(ABORT, 'invalid asset');
END;
