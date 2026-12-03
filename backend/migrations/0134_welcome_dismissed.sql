-- Whether the reader dismissed Home's welcome tour card, shared by every device so
-- it stays gone on a new one. NULL until any device has said: a device that hid
-- the card before this existed sends its choice up on its next refresh.
ALTER TABLE users ADD COLUMN welcome_dismissed INTEGER;
