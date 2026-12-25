-- Sign-in for the phone apps (routes/native-auth.ts). An app can only be reached on its
-- own URL scheme, which another app could also claim, so the session never travels there:
-- the callback hands over a one-time code, which is worth nothing without the secret the
-- app kept. This column is that secret's SHA-256 (base64url).
ALTER TABLE oauth_state ADD COLUMN native_challenge TEXT;

-- One row per finished app sign-in, waiting for the app to trade its code. Single use
-- (the trade deletes it) and short-lived (expires_at, cleaned up hourly).
CREATE TABLE native_sign_in (
  code TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
