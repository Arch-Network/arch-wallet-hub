-- Follow-up to 025. A create proof is reserved while the sub-org is
-- being made, then consumed in the same transaction that saves the
-- wallet. Sends are counted by the time each code was reserved.
--
-- Additive and safe while the previous API is still serving:
--   * New columns are nullable.
--   * Old rows keep their current status.
--   * The sends table is unused until the new API writes it.
--
-- Rollback (after the new API is no longer running):
--   DROP TABLE IF EXISTS recovery_email_confirmation_sends;
--   ALTER TABLE recovery_email_confirmations
--     DROP COLUMN IF EXISTS reserved_at,
--     DROP COLUMN IF EXISTS created_wallet,
--     DROP COLUMN IF EXISTS verification_token;
--   ALTER TABLE recovery_email_confirmations
--     DROP CONSTRAINT IF EXISTS recovery_email_confirmations_status_check;
--   ALTER TABLE recovery_email_confirmations
--     ADD CONSTRAINT recovery_email_confirmations_status_check
--     CHECK (status IN ('pending', 'proved', 'consumed', 'expired', 'failed'));

ALTER TABLE recovery_email_confirmations
  DROP CONSTRAINT IF EXISTS recovery_email_confirmations_status_check;

ALTER TABLE recovery_email_confirmations
  ADD CONSTRAINT recovery_email_confirmations_status_check
  CHECK (status IN ('pending', 'proved', 'reserved', 'consumed', 'expired', 'failed'));

ALTER TABLE recovery_email_confirmations
  ADD COLUMN IF NOT EXISTS reserved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_wallet JSONB,
  ADD COLUMN IF NOT EXISTS verification_token TEXT;

CREATE TABLE IF NOT EXISTS recovery_email_confirmation_sends (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id           UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id          UUID REFERENCES users(id) ON DELETE CASCADE,
  email_hash       TEXT NOT NULL,
  caller_key       TEXT,
  confirmation_id  UUID,
  reserved_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at          TIMESTAMPTZ,
  status           TEXT NOT NULL DEFAULT 'reserved'
                   CHECK (status IN ('reserved', 'sent', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_recovery_email_confirmation_sends_email
  ON recovery_email_confirmation_sends (app_id, email_hash, reserved_at DESC);

CREATE INDEX IF NOT EXISTS idx_recovery_email_confirmation_sends_user
  ON recovery_email_confirmation_sends (app_id, user_id, reserved_at DESC);

CREATE INDEX IF NOT EXISTS idx_recovery_email_confirmation_sends_caller
  ON recovery_email_confirmation_sends (app_id, caller_key, reserved_at DESC);
