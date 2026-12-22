/**
 * The service worker telling tabs about changes another extension page
 * made, with real encryption and a separate module copy per context.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRealm, stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";
import type { WalletAccount } from "../../state/types";

const PASSWORD = "correct horse";
const SITE = "https://dapp.example";
const TAPROOT_A = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";
const TAPROOT_B = "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr";

/** An Arch-held key: the same key has an address on both networks. */
const account = (id: string, btcAddress: string): WalletAccount => ({
  id,
  label: id,
  btcAddress,
  publicKeyHex: "02" + "aa".repeat(32),
  archAddress: `arch-${id}`,
  kind: "turnkey",
  turnkeyResourceId: id,
  organizationId: "org",
  authMethod: "passkey",
  createdAt: 1,
});

const TABS = [
  { id: 1, url: `${SITE}/app` },
  { id: 2, url: `${SITE}/other-tab` },
  { id: 3, url: "https://unconnected.example/" },
  { id: 4, url: "https://dapp.example.evil.test/" },
  { id: 5, url: "http://dapp.example/" },
  { id: 6, url: "data:text/html,x" },
];

let sent: Array<{ tabId: number; event: string; data?: any; origin: string }>;

async function boot() {
  const popup = await loadRealm();
  const worker = await loadRealm();
  // Loaded after the worker realm, so it shares that realm's modules.
  const events = await import("../provider-events");
  await popup.keystore.seal(
    PASSWORD,
    walletState({
      accounts: [account("a", TAPROOT_A), account("b", TAPROOT_B)],
      activeAccountId: "a",
      network: "testnet4",
      connectedSites: { [SITE]: { origin: SITE, connectedAt: 1, accountId: "a" } },
    }),
  );
  events.startProviderEvents();
  await events.syncProviderEvents();
  return { popup: popup.walletStore, worker: worker.walletStore, flush: events.syncProviderEvents };
}

/** What the connected origin's first tab heard since the last call. */
function heard() {
  const messages = sent.splice(0);
  expect(new Set(messages.map((m) => m.tabId))).toEqual(new Set(messages.length ? [1, 2] : []));
  return messages.filter((m) => m.tabId === 1).map((m) => [m.event, m.data]);
}

beforeEach(() => {
  stubExtensionStorage();
  stubWebLocks();
  sent = [];
  (chrome as any).tabs = {
    query: vi.fn(async () => TABS),
    sendMessage: vi.fn(async (tabId: number, message: any) => {
      expect(message).toMatchObject({ channel: "arch-wallet-provider", direction: "to-page" });
      sent.push({ tabId, event: message.event, data: message.data, origin: message.origin });
    }),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("dapp events", () => {
  it("follow account, network and lock changes, to the connected origin's tabs only", async () => {
    const { popup, flush } = await boot();
    const change = async (action: () => Promise<unknown>) => {
      await action();
      await flush();
      return heard();
    };
    expect(sent).toEqual([]);

    expect(await change(() => popup.setActiveAccount("b"))).toEqual([["accountChanged", null]]);
    expect(await change(() => popup.setActiveAccount("a"))).toEqual([
      ["accountChanged", expect.objectContaining({ address: TAPROOT_A, archAddress: "arch-a" })],
    ]);

    const switched = await change(() => popup.setNetwork("mainnet"));
    expect(switched).toEqual([
      ["networkChanged", "mainnet"],
      ["accountChanged", expect.objectContaining({ address: expect.stringMatching(/^bc1p/) })],
    ]);

    expect(await change(() => popup.lock())).toEqual([["lock", undefined]]);
    expect(await change(() => popup.unlock(PASSWORD))).toEqual([["unlock", undefined]]);
    expect(await change(() => popup.disconnectSite(SITE))).toEqual([["disconnect", undefined]]);
    // Nothing more for a site that is gone, whatever happens next.
    expect(await change(() => popup.setActiveAccount("b"))).toEqual([]);
    expect(await change(() => popup.lock())).toEqual([]);
  });

  it("tell a newly connected origin its account, and no one else", async () => {
    const { worker, flush } = await boot();
    await worker.connectSite("https://unconnected.example", {
      origin: "https://unconnected.example",
      connectedAt: 2,
      accountId: "a",
    });
    await flush();

    expect(sent).toEqual([
      {
        tabId: 3,
        origin: "https://unconnected.example",
        event: "accountChanged",
        data: expect.objectContaining({ address: TAPROOT_A }),
      },
    ]);
  });

  it("do not report a lock while a new password's key is still on its way", async () => {
    const { worker, flush } = await boot();
    // The state reads as locked, but this context still holds a key.
    vi.spyOn(worker, "getState").mockResolvedValueOnce(walletState({ locked: true, accounts: [] }));
    await flush();
    expect(sent).toEqual([]);
  });
});
