-- The D1 bookmark after an app's last write through its app password, so the
-- Google Reader API can read from a replica and still see that write
-- (routes/greader.ts, readerDb). NULL until the app first writes.
ALTER TABLE app_passwords ADD COLUMN d1_bookmark TEXT;
