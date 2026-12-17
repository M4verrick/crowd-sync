-- Crowd Sync schema. Applied at start-up; every statement is idempotent.

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('attendee', 'organiser')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Only a SHA-256 of each session token is stored, so a database leak does not leak logins.
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id            BIGSERIAL PRIMARY KEY,
    name          TEXT NOT NULL,
    venue_name    TEXT NOT NULL,
    organiser_id  BIGINT NOT NULL REFERENCES users(id),
    starts_at     TIMESTAMPTZ NOT NULL,
    ends_at       TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
    width_m       REAL NOT NULL,
    height_m      REAL NOT NULL,
    origin_lat    DOUBLE PRECISION NOT NULL,
    origin_lng    DOUBLE PRECISION NOT NULL,
    plan          JSONB,               -- active dispersal plan, NULL when none
    current_wave  INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sectors (
    event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    code     TEXT NOT NULL,
    name     TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
    capacity INT NOT NULL CHECK (capacity >= 0),
    PRIMARY KEY (event_id, code)
);

CREATE TABLE IF NOT EXISTS exits (
    event_id     BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    code         TEXT NOT NULL,
    name         TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL,
    flow_per_min INT NOT NULL CHECK (flow_per_min >= 0),
    is_open      BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (event_id, code)
);

-- Which exits a sector may use, rank 1 = preferred.
CREATE TABLE IF NOT EXISTS sector_exits (
    event_id    BIGINT NOT NULL,
    sector_code TEXT NOT NULL,
    exit_code   TEXT NOT NULL,
    rank        INT NOT NULL,
    PRIMARY KEY (event_id, sector_code, exit_code),
    FOREIGN KEY (event_id, sector_code) REFERENCES sectors(event_id, code) ON DELETE CASCADE,
    FOREIGN KEY (event_id, exit_code) REFERENCES exits(event_id, code) ON DELETE CASCADE
);

-- A ticket is single use: redeemed_by is set once, by a conditional UPDATE.
CREATE TABLE IF NOT EXISTS tickets (
    code             TEXT PRIMARY KEY,
    event_id         BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    sector_code      TEXT NOT NULL,
    seat             TEXT NOT NULL,
    redeemed_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
    redeemed_at      TIMESTAMPTZ,
    location_consent BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (event_id, sector_code) REFERENCES sectors(event_id, code)
);
-- One ticket per person per event.
CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_per_user ON tickets (event_id, redeemed_by) WHERE redeemed_by IS NOT NULL;

-- Latest position only (one row per person per event), in venue metres.
-- Raw GPS is never stored. Rows are purged after a short retention window and when the event ends.
CREATE TABLE IF NOT EXISTS locations (
    event_id    BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    x REAL NOT NULL, y REAL NOT NULL,
    sector_code TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
    id          BIGSERIAL PRIMARY KEY,
    event_id    BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    sector_code TEXT,                  -- NULL = everyone
    body        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
