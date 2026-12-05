-- The private subscriptions space (services/spaces/subscription-store.ts): the
-- CID of each record as Skyreader and the space last agreed on it, so a sync can
-- tell a record another app edited (a CID that moved) from one it already has.
-- NULL until the next sync lists the record, which adopts the CID it finds.
ALTER TABLE spaces_subscription_state ADD COLUMN cid TEXT;
