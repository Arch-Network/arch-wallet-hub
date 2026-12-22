import type { CreateSigningRequest } from "@arch-network/wallet-hub-sdk";
import { isExternalAccount, isLocalAccount, type WalletAccount } from "../state/types";

/**
 * How the Hub identifies the signer of a signing request. Linked and seed
 * wallets hold their own key, so the Hub knows them by address; only
 * Turnkey wallets have a Hub resource.
 */
export function hubSignerForAccount(account: WalletAccount): CreateSigningRequest["signer"] {
  if (isExternalAccount(account) || isLocalAccount(account)) {
    return {
      kind: "external",
      taprootAddress: account.btcAddress,
      publicKeyHex: account.publicKeyHex || undefined,
    };
  }
  return { kind: "turnkey", resourceId: account.turnkeyResourceId };
}
