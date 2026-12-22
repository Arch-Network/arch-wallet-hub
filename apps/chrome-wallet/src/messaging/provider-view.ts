/**
 * What each connected site may currently know about the wallet, and the
 * events that take it from one such view to the next. Pure.
 */

import type { ProviderAccount, WalletEvent } from "../provider/wallet-events";
import { identityAddress } from "../state/account-addresses";
import type { AppState, NetworkId, WalletAccount } from "../state/types";
import { resolveOriginSigningAccount } from "../utils/origin-account";

export interface ProviderView {
  locked: boolean;
  network: NetworkId | null;
  /** One entry per connected origin; null while it has no usable account. */
  sites: Record<string, ProviderAccount | null>;
}

export interface ProviderEvent {
  origin: string;
  event: WalletEvent;
  data?: ProviderAccount | NetworkId | null;
}

/** `account` as a site sees it, or null without an address on `network`. */
export function toProviderAccount(account: WalletAccount, network: NetworkId): ProviderAccount | null {
  const address = identityAddress(account, network);
  if (!address) return null;
  return { address, publicKey: account.publicKeyHex, archAddress: account.archAddress, kind: account.kind };
}

export function providerView(state: AppState, prev: ProviderView | null): ProviderView {
  // No wallet on this device any more.
  if (!state.initialized) return { locked: false, network: null, sites: {} };
  // Locked state can't be read; what the sites saw last still stands.
  if (state.locked) return { network: null, sites: {}, ...prev, locked: true };

  const sites: ProviderView["sites"] = {};
  for (const origin of Object.keys(state.connectedSites)) {
    // Only the site's own account, and only while it is the active one:
    // switching away must not show the site the other account.
    const bound = resolveOriginSigningAccount(state, origin);
    sites[origin] = bound.ok ? toProviderAccount(bound.account, state.network) : null;
  }
  return { locked: false, network: state.network, sites };
}

const sameAccount = (a: ProviderAccount | null, b: ProviderAccount | null) =>
  a?.address === b?.address && a?.publicKey === b?.publicKey && a?.archAddress === b?.archAddress;

export function diffProviderViews(prev: ProviderView | null, next: ProviderView): ProviderEvent[] {
  // The first view is the baseline: nothing has changed yet.
  if (!prev) return [];
  if (next.locked) {
    return prev.locked ? [] : Object.keys(prev.sites).map((origin) => ({ origin, event: "lock" }));
  }

  const events: ProviderEvent[] = Object.keys(prev.sites)
    .filter((origin) => !(origin in next.sites))
    .map((origin) => ({ origin, event: "disconnect" }));

  for (const [origin, account] of Object.entries(next.sites)) {
    if (prev.locked) events.push({ origin, event: "unlock" });
    if (origin in prev.sites && prev.network !== next.network) {
      events.push({ origin, event: "networkChanged", data: next.network });
    }
    if (!sameAccount(prev.sites[origin] ?? null, account)) {
      events.push({ origin, event: "accountChanged", data: account });
    }
  }
  return events;
}
