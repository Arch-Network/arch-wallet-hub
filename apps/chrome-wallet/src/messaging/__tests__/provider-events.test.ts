/**
 * The service worker telling tabs about changes a wallet page asked it to
 * make, with real encryption and a separate module copy per context.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPage, startWorker, stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";
import type { AppState, WalletAccount } from "../../state/types";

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

/** Start the dapp events of the service worker last started; call before opening a page. */
async function startEvents() {
  const events = await import("../provider-events");
  events.startProviderEvents();
  return events.syncProviderEvents;
}

async function boot() {
  const worker = await startWorker();
  await worker.keystore.seal(
    PASSWORD,
    walletState({
      accounts: [account("a", TAPROOT_A), account("b", TAPROOT_B)],
      activeAccountId: "a",
      network: "testnet4",
      connectedSites: { [SITE]: { origin: SITE, connectedAt: 1, accountId: "a" } },
    }),
  );
  // Finish the initial migration before listening for writes. A queued write
  // from the first worker would otherwise survive the simulated restart.
  await worker.walletStore.getState();
  const flush = await startEvents();
  await flush();
  const popup = await openPage();
  return { popup: popup.walletStore, worker: worker.walletStore, flush };
}

/** What the connected origin's first tab heard since the last call. */
function heard() {
  const messages = sent.splice(0);
  expect(new Set(messages.map((m) => m.tabId))).toEqual(new Set(messages.length ? [1, 2] : []));
  return messages.filter((m) => m.tabId === 1).map((m) => [m.event, m.data]);
}

/** Like `heard`, for events the worker has to send without being asked to look. */
async function arrives() {
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
  return heard();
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

    await popup.lock();
    expect(await arrives()).toEqual([["lock", undefined]]);
    await popup.unlock(PASSWORD);
    expect(await arrives()).toEqual([["unlock", undefined]]);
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

  it("tell a site only of the account it was connected with, when that wasn't the active one", async () => {
    const { worker, flush } = await boot();
    const other = "https://unconnected.example";
    await worker.connectSite(other, { origin: other, connectedAt: 2, accountId: "b" });
    await flush();

    expect((await worker.getState()).activeAccountId).toBe("b");
    expect(sent.filter((m) => m.origin === other).map((m) => [m.event, m.data?.archAddress])).toEqual([
      ["accountChanged", "arch-b"],
    ]);
    // The site connected with the account that stopped being active.
    expect(sent.filter((m) => m.origin === SITE).map((m) => [m.tabId, m.event, m.data])).toEqual([
      [1, "accountChanged", null],
      [2, "accountChanged", null],
    ]);
  });

  it("leave the active account alone when the connected one is no longer in the wallet", async () => {
    const { worker, flush } = await boot();
    await worker.connectSite(SITE, { origin: SITE, connectedAt: 2, accountId: "gone" });
    // Left unsent, these events would reach the next test.
    await flush();

    expect((await worker.getState()).activeAccountId).toBe("a");
  });

  it("report the lock that a restarted service worker comes up with", async () => {
    const { popup } = await boot();

    await startWorker();
    await startEvents();
    expect(await arrives()).toEqual([["lock", undefined]]);

    await popup.unlock(PASSWORD);
    expect(await arrives()).toEqual([["unlock", undefined]]);
  });

  it("say nothing when the password changes, and still report the next lock", async () => {
    const { popup, flush } = await boot();

    await popup.changePassword(PASSWORD, "battery staple");
    await flush();
    expect(sent).toEqual([]);

    await popup.lock();
    expect(await arrives()).toEqual([["lock", undefined]]);
  });

  it("do not report a lock while a new password's key is still on its way", async () => {
    const { worker, flush } = await boot();
    // The state reads as locked, but this context still holds a key.
    vi.spyOn(worker, "getState").mockResolvedValueOnce(walletState({ locked: true, accounts: [] }) as AppState);
    await flush();
    expect(sent).toEqual([]);
  });
});
