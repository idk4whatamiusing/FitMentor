-- Photo meal logs belong to a user. Only a small JPEG preview is retained.
CREATE TABLE IF NOT EXISTS meal_entries (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date        TEXT NOT NULL,
    name        TEXT NOT NULL,
    calories    BIGINT NOT NULL CHECK (calories BETWEEN 1 AND 6000),
    protein_g   BIGINT NOT NULL CHECK (protein_g BETWEEN 0 AND 400),
    carbs_g     BIGINT NOT NULL CHECK (carbs_g BETWEEN 0 AND 900),
    fat_g       BIGINT NOT NULL CHECK (fat_g BETWEEN 0 AND 500),
    photo_thumbnail TEXT CHECK (
        photo_thumbnail IS NULL OR
        (char_length(photo_thumbnail) <= 100000 AND photo_thumbnail LIKE 'data:image/jpeg;base64,%')
    ),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (char_length(name) BETWEEN 1 AND 120)
);

CREATE INDEX IF NOT EXISTS idx_meal_entries_user_date
    ON meal_entries(user_id, date, created_at DESC);

INSERT INTO schema_migrations (version) VALUES ('0011_meal_entries')
ON CONFLICT (version) DO NOTHING;
