-- Follow-up to 024. A confirmation started before a wallet exists has
-- no user yet, so user_id is optional. After the code succeeds the
-- challenge is `proved` until the wallet is created with that proof,
-- or until Turnkey already shows the address, or until the user's own
-- session writes the address and the Hub reads it back.
--
-- Additive and safe while the previous API is still serving:
--   * user_id stays a foreign key when it is present.
--   * Old rows keep status pending/consumed/expired/failed.
--
-- Rollback (after the new API is no longer running):
--   DELETE FROM recovery_email_confirmations WHERE user_id IS NULL;
--   ALTER TABLE recovery_email_confirmations
--     ALTER COLUMN user_id SET NOT NULL;
--   ALTER TABLE recovery_email_confirmations
--     DROP CONSTRAINT IF EXISTS recovery_email_confirmations_status_check;
--   ALTER TABLE recovery_email_confirmations
--     ADD CONSTRAINT recovery_email_confirmations_status_check
--     CHECK (status IN ('pending', 'consumed', 'expired', 'failed'));

ALTER TABLE recovery_email_confirmations
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE recovery_email_confirmations
  DROP CONSTRAINT IF EXISTS recovery_email_confirmations_status_check;

ALTER TABLE recovery_email_confirmations
  ADD CONSTRAINT recovery_email_confirmations_status_check
  CHECK (status IN ('pending', 'proved', 'consumed', 'expired', 'failed'));
