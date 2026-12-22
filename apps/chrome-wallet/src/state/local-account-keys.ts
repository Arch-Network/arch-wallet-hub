/**
 * Per-network keys of a seed-phrase (`kind === "local"`) account.
 *
 * BIP-86 uses a different path per network, so one phrase has a different
 * key, Bitcoin address and Arch account on testnet4 and mainnet. Builds up
 * to 0.10.3 stored only the key of the network the wallet was created on
 * and re-encoded its address for the other one. Money sent to that address
 * is locked to the wrong path's key; `legacyLocalKey` records it so it can
 * still be found and spent.
 *
 * The rest of the app reads `btcAddress` / `publicKeyHex` / `archAddress`.
 * Those are kept equal to the key in use on the selected network by
 * `applyLocalKey`, which the store runs on every read and network switch.
 */
import type { LegacyLocalKey, LocalAccountKey, NetworkId, WalletAccount } from "./types";
import { deriveLocalTaprootAccounts } from "../crypto/local-derivation";
import { reEncodeTaprootAddress } from "../utils/addressNetwork";

/**
 * What builds up to 0.10.3 showed on the other network for a wallet they
 * created on `createdOn`: the same key under the other address prefix.
 */
export function legacyLocalKeyFrom(
  localKeys: Record<NetworkId, LocalAccountKey>,
  createdOn: NetworkId,
): LegacyLocalKey {
  const network = createdOn === "mainnet" ? "testnet4" : "mainnet";
  const key = localKeys[createdOn];
  return { ...key, network, btcAddress: reEncodeTaprootAddress(key.btcAddress, network) };
}

/** The wrong-path key older builds showed on `network`, if this wallet has one there. */
export function legacyLocalKeyOn(account: WalletAccount, network: NetworkId): LegacyLocalKey | null {
  return account.legacyLocalKey?.network === network ? account.legacyLocalKey : null;
}

/** True while the user is viewing this wallet's previous address on `network`. */
export function isViewingLegacyKey(account: WalletAccount, network: NetworkId): boolean {
  return !!account.viewLegacyLocalKey && legacyLocalKeyOn(account, network) !== null;
}

/** The key in use on `network`, or null for a wallet that was never migrated. */
export function activeLocalKey(account: WalletAccount, network: NetworkId): LocalAccountKey | null {
  if (isViewingLegacyKey(account, network)) return legacyLocalKeyOn(account, network);
  return account.localKeys?.[network] ?? null;
}

/** `account` with its standard BIP-86 key, for showing where to receive. */
export function withStandardLocalKey(account: WalletAccount, network: NetworkId): WalletAccount {
  const key = account.localKeys?.[network];
  return key ? { ...account, ...key, viewLegacyLocalKey: false } : account;
}

/** Point the account's top-level key fields at the one in use on `network`. Returns whether they changed. */
export function applyLocalKey(account: WalletAccount, network: NetworkId): boolean {
  const key = activeLocalKey(account, network);
  if (!key) return false;
  const { btcAddress, publicKeyHex, archAddress } = key;
  if (
    account.btcAddress === btcAddress &&
    account.publicKeyHex === publicKeyHex &&
    account.archAddress === archAddress
  ) {
    return false;
  }
  Object.assign(account, { btcAddress, publicKeyHex, archAddress });
  return true;
}

/**
 * Upgrade an account written before per-network keys, then apply the one
 * for `network`. An account whose phrase can't be read is left as it was:
 * a failed upgrade must never stop the wallet from unlocking.
 */
export function migrateLocalAccount(
  account: WalletAccount,
  mnemonic: string | undefined,
  network: NetworkId,
): boolean {
  let changed = false;
  if (!account.localKeys && mnemonic) {
    try {
      const localKeys = deriveLocalTaprootAccounts(mnemonic);
      const createdOn = (["testnet4", "mainnet"] as const).find(
        (id) => localKeys[id].publicKeyHex === account.publicKeyHex,
      );
      if (createdOn) account.legacyLocalKey = legacyLocalKeyFrom(localKeys, createdOn);
      account.localKeys = localKeys;
      changed = true;
    } catch {
      return false;
    }
  }
  return applyLocalKey(account, network) || changed;
}
