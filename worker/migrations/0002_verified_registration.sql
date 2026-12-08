-- Verified registration: Discord OAuth + e-mail code
-- Run manually in the D1 Console (or `wrangler d1 execute 2020mods-forum --remote --file=...`).
-- ALTER TABLE is used with constant DEFAULT values only, as required by the project spec.

ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN discord_id TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN verified_by TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS pending_registrations (
    username TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'email',
    email TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    code_hash TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS discord_states (
    state TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS login_tickets (
    ticket TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_discord_states_expires ON discord_states(expires_at);
CREATE INDEX IF NOT EXISTS idx_login_tickets_expires ON login_tickets(expires_at);
