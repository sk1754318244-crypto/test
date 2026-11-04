export const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS auth_users (
 username TEXT PRIMARY KEY, salt TEXT NOT NULL, password_hash TEXT NOT NULL,
 iterations INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES auth_users(username), expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_session_expiry ON auth_sessions(expires_at);
CREATE TABLE IF NOT EXISTS auth_limits (
 bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_limit_expiry ON auth_limits(expires_at);
CREATE TABLE IF NOT EXISTS auth_admins (
 username TEXT PRIMARY KEY REFERENCES auth_users(username)
);
CREATE TABLE IF NOT EXISTS auth_admin_sessions (
 token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES auth_users(username), expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_admin_session_expiry ON auth_admin_sessions(expires_at);
`;
