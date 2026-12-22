import type { StoredState, WalletAccount } from "./types";

/**
 * Same wallet as `existing`? Ids match, or both are Turnkey wallets
 * with the same Hub resource id, or the same sub-org and public key.
 * The last case catches rows written by older recovery builds, which
 * stored Turnkey's wallet id where the Hub resource id belongs.
 */
function isSameWallet(existing: WalletAccount, incoming: WalletAccount): boolean {
  if (existing.id === incoming.id) return true;
  if (existing.kind !== "turnkey" || incoming.kind !== "turnkey") return false;
  if (
    incoming.turnkeyResourceId &&
    existing.turnkeyResourceId === incoming.turnkeyResourceId
  ) {
    return true;
  }
  return (
    !!incoming.organizationId &&
    !!incoming.publicKeyHex &&
    existing.organizationId === incoming.organizationId &&
    existing.publicKeyHex === incoming.publicKeyHex
  );
}

/**
 * Put `account` into `state.accounts` and make it active. A row for
 * the same wallet is replaced in place (and any duplicates of it
 * dropped); otherwise the account is appended. Connected sites bound
 * to a replaced row's old id follow it to the new id. Every other
 * account, contact, site and setting is left alone. Mutates `state`.
 */
export function upsertAccountInState(
  state: StoredState,
  account: WalletAccount,
  opts: { keepExistingLabel?: boolean } = {},
): StoredState {
  const matches = state.accounts.filter((a) => isSameWallet(a, account));
  const first = matches[0];
  let next: WalletAccount = account;
  if (first) {
    next = {
      ...first,
      ...account,
      label: opts.keepExistingLabel && first.label ? first.label : account.label,
      createdAt: first.createdAt ?? account.createdAt,
    };
    const replacedIds = new Set(matches.map((a) => a.id));
    const at = state.accounts.indexOf(first);
    state.accounts = state.accounts.filter((a) => !matches.includes(a));
    state.accounts.splice(at, 0, next);
    for (const site of Object.values(state.connectedSites ?? {})) {
      if (site.accountId && replacedIds.has(site.accountId)) {
        site.accountId = next.id;
      }
    }
  } else {
    state.accounts.push(next);
  }
  state.activeAccountId = next.id;
  return state;
}
