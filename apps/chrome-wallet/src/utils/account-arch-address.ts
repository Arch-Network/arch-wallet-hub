import type { WalletAccount } from "../state/types";
import { deriveArchAccountAddress } from "./arch-address";

type ArchKeyFields = Pick<WalletAccount, "archAddress" | "publicKeyHex">;

/**
 * The account's Arch address, worked out on this device: the stored
 * address, else one derived from the public key. Empty when neither is
 * known. Arch addresses don't depend on the network.
 */
export function localArchAddress(account: ArchKeyFields): string {
  if (account.archAddress) return account.archAddress;
  if (!account.publicKeyHex) return "";
  try {
    return deriveArchAccountAddress(account.publicKeyHex);
  } catch {
    return "";
  }
}

/**
 * The address the indexer lists the account's APL tokens under. Same
 * choice as the Dashboard, so a token shown there is found here too.
 */
export function aplTokenOwnerAddress(account: ArchKeyFields & Pick<WalletAccount, "btcAddress">): string {
  return localArchAddress(account) || account.btcAddress;
}
