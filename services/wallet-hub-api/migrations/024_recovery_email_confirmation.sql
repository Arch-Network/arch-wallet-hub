-- Confirm a recovery email with a code before it can receive recovery
-- or sign-in mail.
--
-- Additive and safe while the previous API is still serving:
--   * New columns are nullable, or default in a way old writes ignore.
--   * users.recovery_email stays the address recovery and sign-in look up.
--     Existing rows keep that value, so nobody loses the address they
--     already use. Rows that already have proof are marked verified.
--     Rows without proof stay usable and are confirmed later.
--   * A newly submitted address is stored in recovery_email_pending until
--     its owner enters a code. Pending addresses are not recovery_email.
--
-- Number 024: 023 was used by a migration that was later removed.
--
-- Rollback (after the new API is no longer running):
--   DROP TABLE IF EXISTS recovery_email_confirmations;
--   ALTER TABLE users
--     DROP COLUMN IF EXISTS recovery_email_pending,
--     DROP COLUMN IF EXISTS recovery_email_pending_at,
--     DROP COLUMN IF EXISTS recovery_email_verified_at;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS recovery_email_pending TEXT,
  ADD COLUMN IF NOT EXISTS recovery_email_pending_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recovery_email_verified_at TIMESTAMPTZ;

-- Proof already on file: a verified primary email, a verified email
-- identity, or a wallet this inbox has already signed in to.
UPDATE users
   SET recovery_email_verified_at = email_verified_at
 WHERE recovery_email IS NOT NULL
   AND recovery_email_verified_at IS NULL
   AND email_verified_at IS NOT NULL
   AND primary_email IS NOT NULL
   AND lower(primary_email) = lower(recovery_email);

UPDATE users u
   SET recovery_email_verified_at = i.verified_at
  FROM user_identities i
 WHERE i.app_id = u.app_id
   AND i.user_id = u.id
   AND i.kind = 'email'
   AND i.verified_at IS NOT NULL
   AND u.recovery_email IS NOT NULL
   AND u.recovery_email_verified_at IS NULL
   AND lower(i.subject) = lower(u.recovery_email);

UPDATE users u
   SET recovery_email_verified_at = NOW()
  FROM turnkey_resources r
 WHERE r.app_id = u.app_id
   AND r.user_id = u.id
   AND r.verified_email IS NOT NULL
   AND u.recovery_email IS NOT NULL
   AND u.recovery_email_verified_at IS NULL
   AND lower(r.verified_email) = lower(u.recovery_email);

CREATE TABLE IF NOT EXISTS recovery_email_confirmations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id          UUID NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_hash      TEXT NOT NULL,
  otp_id          TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'consumed', 'expired', 'failed')),
  attempts        INT NOT NULL DEFAULT 0,
  otp_start_count INT NOT NULL DEFAULT 0,
  otp_started_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ NOT NULL,
  consumed_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_recovery_email_confirmations_user
  ON recovery_email_confirmations (app_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_recovery_email_confirmations_email_hash
  ON recovery_email_confirmations (app_id, email_hash, created_at DESC);
