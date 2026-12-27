-- Accounts being deleted (services/account-deletion.ts). A row is written when the
-- reader asks and removed with the last of their data, so it holds a DID only while
-- the deletion runs. While it's there the account can't sign in, and every delete the
-- job makes checks for it, so a late job can't touch an account made again since.
CREATE TABLE account_deletions (
  did TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL,
  -- When the job last made progress; the cron starts a quiet one again.
  touched_at INTEGER NOT NULL
);
