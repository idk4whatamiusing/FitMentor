-- Track when an upload is no longer referenced so the daily cleanup can
-- remove its R2 object. Quota accounting treats `deleted` rows as free.

ALTER TABLE media_uploads ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_media_uploads_status_created
    ON media_uploads(status, created_at);

INSERT INTO schema_migrations (version) VALUES ('0010_media_cleanup')
ON CONFLICT (version) DO NOTHING;
