-- Extend turnkey_resources.auth_method to support external wallet auth
-- ("wallet"): a sub-org whose root user is authenticated by an Ethereum
-- (secp256k1) or Solana (ed25519) wallet API key instead of a passkey or
-- email OTP.
ALTER TABLE turnkey_resources
  DROP CONSTRAINT IF EXISTS turnkey_resources_auth_method_check;
ALTER TABLE turnkey_resources
  ADD CONSTRAINT turnkey_resources_auth_method_check
  CHECK (auth_method IS NULL OR auth_method IN ('passkey', 'email', 'oauth', 'wallet'));

ALTER TABLE turnkey_resources
  ADD COLUMN IF NOT EXISTS wallet_chain TEXT
  CHECK (wallet_chain IS NULL OR wallet_chain IN ('ethereum', 'solana'));

ALTER TABLE turnkey_resources
  ADD COLUMN IF NOT EXISTS wallet_address TEXT;
