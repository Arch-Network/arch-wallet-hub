-- One wallet-auth sub-org per (app, chain, address). Concurrent creates
-- currently race past the resolve lookup and can insert two rows for the
-- same external wallet; this index makes the second insert fail with 23505
-- so the create path can return the winning row.
--
-- lower(wallet_address) matches the Ethereum resolve comparison. Solana
-- addresses are stored as submitted; lower() is still applied so the
-- predicate stays one expression. Partial: only wallet-auth rows that
-- actually carry a chain and address participate.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_turnkey_resources_app_wallet_auth_address
  ON turnkey_resources (app_id, wallet_chain, lower(wallet_address))
  WHERE auth_method = 'wallet'
    AND wallet_chain IS NOT NULL
    AND wallet_address IS NOT NULL;
