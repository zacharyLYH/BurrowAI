-- One append-only trace per run or request. Query with the trace-query skill;
-- there is no maintained read view.
CREATE TABLE IF NOT EXISTS traces (
  trace_id         TEXT PRIMARY KEY,
  parent_trace_id  TEXT,
  link_kind        TEXT,
  burrow_id        TEXT,
  node_id          TEXT,
  email            TEXT,
  trigger          TEXT NOT NULL,
  name             TEXT NOT NULL,
  status           TEXT NOT NULL,
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  duration_ms      INTEGER,
  schema_version   INTEGER NOT NULL,
  attrs_json       TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  error_json       TEXT
);

CREATE INDEX IF NOT EXISTS traces_email ON traces(email, started_at);
CREATE INDEX IF NOT EXISTS traces_burrow ON traces(burrow_id, started_at);
CREATE INDEX IF NOT EXISTS traces_node ON traces(node_id, started_at);
CREATE INDEX IF NOT EXISTS traces_status ON traces(status, started_at);

CREATE TABLE IF NOT EXISTS spans (
  trace_id         TEXT NOT NULL,
  span_id          TEXT NOT NULL,
  parent_span_id   TEXT,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  status           TEXT NOT NULL,
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER NOT NULL,
  duration_ms      INTEGER NOT NULL,
  schema_version   INTEGER NOT NULL,
  attrs_json       TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  error_json       TEXT,
  PRIMARY KEY (trace_id, span_id),
  FOREIGN KEY (trace_id) REFERENCES traces(trace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS spans_trace ON spans(trace_id, started_at);
CREATE INDEX IF NOT EXISTS spans_name_status ON spans(name, status, started_at);
CREATE INDEX IF NOT EXISTS spans_kind ON spans(kind, started_at);
