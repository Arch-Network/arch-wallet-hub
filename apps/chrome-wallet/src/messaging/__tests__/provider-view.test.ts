import { describe, expect, it } from "vitest";
import { walletAccount, walletState } from "../../state/__tests__/extension-realms";
import type { AppState } from "../../state/types";
import { diffProviderViews, providerView, type ProviderView } from "../provider-view";

const SITE = "https://dapp.example";
const connected = (accountId: string) => ({ [SITE]: { origin: SITE, connectedAt: 1, accountId } });
const accounts = [walletAccount("a"), walletAccount("b")];
const state = (overrides: Partial<AppState> = {}) =>
  walletState({
    accounts,
    activeAccountId: "a",
    network: "testnet4",
    connectedSites: connected("a"),
    ...overrides,
  }) as AppState;

const unlocked = providerView(state(), null);
const next = (view: ProviderView, overrides: Partial<AppState>) => {
  const to = providerView(state(overrides), view);
  return { view: to, events: diffProviderViews(view, to) };
};

describe("what a site may see", () => {
  it("is its own account while that account is active", () => {
    expect(unlocked.sites[SITE]).toMatchObject({ address: "tb1qa" });
  });

  it("never becomes the other account", () => {
    const { view, events } = next(unlocked, { activeAccountId: "b" });
    expect(view.sites[SITE]).toBeNull();
    expect(events).toEqual([{ origin: SITE, event: "accountChanged", data: null }]);
    expect(JSON.stringify(events)).not.toContain("tb1qb");
  });

  it("follows the legacy binding by address, and gives an unknown binding nothing", () => {
    expect(providerView(state({ connectedSites: connected("tb1qa") }), null).sites[SITE]).not.toBeNull();
    expect(providerView(state({ connectedSites: connected("") }), null).sites[SITE]).toBeNull();
  });
});

describe("events between two views", () => {
  it("are none for the first view or an unrelated state write", () => {
    expect(diffProviderViews(null, unlocked)).toEqual([]);
    expect(next(unlocked, { autoLockMinutes: 99 }).events).toEqual([]);
  });

  it("report lock once, then unlock", () => {
    const locked = next(unlocked, { locked: true, connectedSites: {}, accounts: [] });
    expect(locked.events).toEqual([{ origin: SITE, event: "lock" }]);
    expect(next(locked.view, { locked: true }).events).toEqual([]);
    expect(next(locked.view, {}).events).toEqual([{ origin: SITE, event: "unlock" }]);
  });

  it("report what changed while locked, after unlock", () => {
    const locked = next(unlocked, { locked: true }).view;
    expect(next(locked, { activeAccountId: "b" }).events).toEqual([
      { origin: SITE, event: "unlock" },
      { origin: SITE, event: "accountChanged", data: null },
    ]);
  });

  it("report a network switch, and the account gone with it", () => {
    // A linked wallet only has the addresses it returned for a network.
    expect(next(unlocked, { network: "mainnet" }).events).toEqual([
      { origin: SITE, event: "networkChanged", data: "mainnet" },
      { origin: SITE, event: "accountChanged", data: null },
    ]);
  });

  it("report a disconnect to the removed origin", () => {
    expect(next(unlocked, { connectedSites: {} }).events).toEqual([{ origin: SITE, event: "disconnect" }]);
  });

  it("report a disconnect when the wallet is removed", () => {
    const wiped = next(unlocked, { initialized: false, locked: true });
    expect(wiped.events).toEqual([{ origin: SITE, event: "disconnect" }]);
    expect(wiped.view.sites).toEqual({});
  });
});
