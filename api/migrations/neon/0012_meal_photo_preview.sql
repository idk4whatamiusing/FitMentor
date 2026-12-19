-- Bring databases that received the first draft of 0011 onto the final schema.
-- This is harmless on a fresh database that already has photo_thumbnail.
ALTER TABLE meal_entries ADD COLUMN IF NOT EXISTS photo_thumbnail TEXT;
ALTER TABLE meal_entries DROP COLUMN IF EXISTS photo_key;
ALTER TABLE meal_entries DROP CONSTRAINT IF EXISTS meal_entries_photo_thumbnail_check;
ALTER TABLE meal_entries ADD CONSTRAINT meal_entries_photo_thumbnail_check CHECK (
    photo_thumbnail IS NULL OR
    (char_length(photo_thumbnail) <= 100000 AND photo_thumbnail LIKE 'data:image/jpeg;base64,%')
);

INSERT INTO schema_migrations (version) VALUES ('0012_meal_photo_preview')
ON CONFLICT (version) DO NOTHING;
