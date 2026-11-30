-- Milestones are awarded in CockroachDB and never re-derived on read.
-- A community post stores a snapshot card, not a foreign key to this table.

CREATE TABLE IF NOT EXISTS milestones (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    threshold  BIGINT NOT NULL,
    awarded_at TEXT NOT NULL DEFAULT (now()::text),
    UNIQUE(user_id, kind, threshold)
);
CREATE INDEX IF NOT EXISTS idx_milestones_user_awarded
    ON milestones(user_id, awarded_at DESC);

INSERT INTO schema_migrations (version) VALUES ('0009_milestones')
ON CONFLICT (version) DO NOTHING;
