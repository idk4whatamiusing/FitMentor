-- Fresh PostgreSQL baseline for FitMentor on Neon.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (now()::text)
);

CREATE TABLE IF NOT EXISTS users (
    id             TEXT PRIMARY KEY,
    cf_access_sub  TEXT UNIQUE NOT NULL,
    email          TEXT UNIQUE NOT NULL,
    name           TEXT NOT NULL DEFAULT 'Friend',
    created_at     TEXT NOT NULL DEFAULT (now()::text),
    updated_at     TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_users_cf_access_sub ON users(cf_access_sub);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS profiles (
    id                TEXT PRIMARY KEY,
    user_id           TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name              TEXT NOT NULL DEFAULT 'Friend',
    age               BIGINT NOT NULL DEFAULT 22,
    gender            TEXT NOT NULL DEFAULT 'male',
    height_cm         BIGINT NOT NULL DEFAULT 170,
    weight_kg         BIGINT NOT NULL DEFAULT 65,
    goal              TEXT NOT NULL DEFAULT 'muscle_gain',
    place             TEXT NOT NULL DEFAULT 'gym',
    experience        TEXT NOT NULL DEFAULT 'beginner',
    diet              TEXT NOT NULL DEFAULT 'veg',
    days_per_week     BIGINT NOT NULL DEFAULT 4,
    budget_per_day    BIGINT NOT NULL DEFAULT 150,
    health_conditions TEXT NOT NULL DEFAULT '[]',
    custom_protein_g  BIGINT,
    created_at        TEXT NOT NULL DEFAULT (now()::text),
    updated_at        TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_profiles_user_id ON profiles(user_id);

CREATE TABLE IF NOT EXISTS subscriptions (
    id                    TEXT PRIMARY KEY,
    user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    polar_sub_id          TEXT UNIQUE NOT NULL,
    polar_product_id      TEXT NOT NULL,
    polar_price_id        TEXT NOT NULL,
    tier                  TEXT NOT NULL DEFAULT 'free',
    status                TEXT NOT NULL DEFAULT 'active',
    current_period_start  TEXT,
    current_period_end    TEXT,
    cancel_at_period_end  BIGINT NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL DEFAULT (now()::text),
    updated_at            TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);

CREATE TABLE IF NOT EXISTS daily_logs (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date          TEXT NOT NULL,
    water         BIGINT NOT NULL DEFAULT 0,
    sleep         BIGINT NOT NULL DEFAULT 0,
    steps         BIGINT NOT NULL DEFAULT 0,
    protein_g     BIGINT NOT NULL DEFAULT 0,
    workout_done  BIGINT NOT NULL DEFAULT 0,
    weight_kg     DOUBLE PRECISION,
    created_at    TEXT NOT NULL DEFAULT (now()::text),
    updated_at    TEXT NOT NULL DEFAULT (now()::text),
    UNIQUE(user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_daily_logs_user_date ON daily_logs(user_id, date DESC);

CREATE TABLE IF NOT EXISTS workout_completions (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date          TEXT NOT NULL,
    day_index     BIGINT NOT NULL,
    title         TEXT NOT NULL,
    completed_at  TEXT NOT NULL DEFAULT (now()::text),
    UNIQUE(user_id, date, day_index)
);
CREATE INDEX IF NOT EXISTS idx_workout_completions_user_date ON workout_completions(user_id, date DESC);


CREATE TABLE IF NOT EXISTS chat_sessions (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT 'New Chat',
    messages    TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (now()::text),
    updated_at  TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_id ON chat_sessions(user_id);

CREATE TABLE IF NOT EXISTS meal_plans (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS workout_plans (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS bmi_advice (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS sleep_advice (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS injury_advice (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS form_advice (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL,
    plan TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now()::text),
    updated_at TEXT NOT NULL DEFAULT (now()::text), UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS ai_quota (
    user_id TEXT NOT NULL,
    day     TEXT NOT NULL,
    used    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS ai_quota_seen (
    user_id TEXT NOT NULL,
    day     TEXT NOT NULL,
    PRIMARY KEY (user_id, day)
);

INSERT INTO schema_migrations (version) VALUES ('0001_init')
ON CONFLICT (version) DO NOTHING;

-- One subscription row per user, so Polar webhooks can upsert with
-- ON CONFLICT (user_id).
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_user_unique ON subscriptions(user_id);

INSERT INTO schema_migrations (version) VALUES ('0002_subscriptions_unique')
ON CONFLICT (version) DO NOTHING;

-- Community feature tables (ported from the old D1/Gleam implementation).

CREATE TABLE IF NOT EXISTS community_posts (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '{}',
    parent_id   TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
    reshare_id  TEXT REFERENCES community_posts(id) ON DELETE SET NULL,
    hidden      BIGINT NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_posts_user ON community_posts(user_id);
CREATE INDEX IF NOT EXISTS idx_community_posts_parent ON community_posts(parent_id);

CREATE TABLE IF NOT EXISTS community_likes (
    post_id    TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (now()::text),
    PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_community_likes_post ON community_likes(post_id);

CREATE TABLE IF NOT EXISTS community_notifications (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    actor_id   TEXT NOT NULL,
    post_id    TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,
    read       BIGINT NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (now()::text)
);
CREATE INDEX IF NOT EXISTS idx_community_notifications_user
    ON community_notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS community_reports (
    id          TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    post_id     TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    reason      TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (now()::text)
);

CREATE TABLE IF NOT EXISTS community_blocks (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (now()::text),
    PRIMARY KEY (blocker_id, blocked_id)
);

INSERT INTO schema_migrations (version) VALUES ('0003_community')
ON CONFLICT (version) DO NOTHING;

-- Short-lived state for the browser-based Google OAuth redirect flow.
-- The app starts a state, opens Google in the system browser, and polls
-- until the callback stores the FitMentor JWT against that state.

CREATE TABLE IF NOT EXISTS google_auth_states (
    state       TEXT PRIMARY KEY,
    status      TEXT NOT NULL DEFAULT 'pending',
    token       TEXT,
    user_json   TEXT,
    error       TEXT,
    created_at  TEXT NOT NULL DEFAULT (now()::text),
    expires_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_auth_states_expires
    ON google_auth_states(expires_at);

INSERT INTO schema_migrations (version) VALUES ('0004_google_auth_states')
ON CONFLICT (version) DO NOTHING;

-- Coach messages as rows, with an embedding for cross-session recall.
--
-- Replaces the JSON blob in chat_sessions.messages as the read/write source.
-- The blob is still dual-written for now so older web clients keep working;
-- it can be dropped once every client reads chat_messages.
--
-- Embeddings are 1024-dimensional (Workers AI `@cf/baai/bge-m3`) and are
-- unit-normalised, so the L2 index ranks like cosine similarity.

CREATE TABLE IF NOT EXISTS chat_messages (
    id          TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL,
    user_id     TEXT NOT NULL,
    role        TEXT NOT NULL,
    content     TEXT NOT NULL,
    embedding   VECTOR(1024),
    seq         BIGINT GENERATED BY DEFAULT AS IDENTITY,
    created_at  TEXT NOT NULL DEFAULT (now()::text)
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session
    ON chat_messages (session_id, seq);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user
    ON chat_messages (user_id, seq DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_embedding ON chat_messages USING hnsw (embedding vector_l2_ops);


-- Long-term coach memory: durable facts and rolling session summaries.
--
-- Facts are injected on every turn, so they never depend on retrieval luck.
-- Summaries are embedded and retrieved across sessions, and also cover the
-- older turns of the current session once the recent-token window ends.

CREATE TABLE IF NOT EXISTS coach_facts (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    fact            TEXT NOT NULL,
    embedding       VECTOR(1024),
    source_session  TEXT,
    active          BOOL NOT NULL DEFAULT true,
    created_at      TEXT NOT NULL DEFAULT (now()::text),
    updated_at      TEXT NOT NULL DEFAULT (now()::text)
);

CREATE INDEX IF NOT EXISTS idx_coach_facts_user
    ON coach_facts (user_id, active, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_coach_facts_embedding ON coach_facts USING hnsw (embedding vector_l2_ops);

CREATE TABLE IF NOT EXISTS coach_summaries (
    session_id        TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL,
    summary           TEXT NOT NULL,
    embedding         VECTOR(1024),
    covered_until_seq INT8 NOT NULL DEFAULT 0,
    updated_at        TEXT NOT NULL DEFAULT (now()::text)
);

CREATE INDEX IF NOT EXISTS idx_coach_summaries_user
    ON coach_summaries (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_coach_summaries_embedding ON coach_summaries USING hnsw (embedding vector_l2_ops);

-- Denormalise the post author's display name.
--

ALTER TABLE community_posts ADD COLUMN IF NOT EXISTS author_name TEXT NOT NULL DEFAULT 'User';

UPDATE community_posts p
SET author_name = COALESCE(
    (SELECT u.name FROM users u WHERE u.cf_access_sub = p.user_id),
    'User'
)
WHERE p.author_name = 'User';

INSERT INTO schema_migrations (version) VALUES ('0007_community_author')
ON CONFLICT (version) DO NOTHING;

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

-- Milestones are durable awards and are never re-derived on read.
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

-- Track when an upload is no longer referenced so the daily cleanup can
-- remove its R2 object. Quota accounting treats `deleted` rows as free.

ALTER TABLE media_uploads ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_media_uploads_status_created
    ON media_uploads(status, created_at);

INSERT INTO schema_migrations (version) VALUES ('0010_media_cleanup')
ON CONFLICT (version) DO NOTHING;
