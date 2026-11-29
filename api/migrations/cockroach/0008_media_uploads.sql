-- Media uploads and their lifecycle.
--
-- Bytes live in Cloudflare R2; this table is the source of truth for
-- ownership, quota accounting, and which object keys a post may reference.
-- A row starts as `pending` when the client asks for a presigned PUT URL and
-- becomes `claimed` when a post or reply references the key.

CREATE TABLE IF NOT EXISTS media_uploads (
    object_key   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    kind         TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes   BIGINT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    post_id      TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    claimed_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_uploads_user
    ON media_uploads(user_id, created_at DESC);

INSERT INTO schema_migrations (version) VALUES ('0008_media_uploads')
ON CONFLICT (version) DO NOTHING;
