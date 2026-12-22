/**
 * The real service worker answering a dapp: `connect()` carries the
 * network, lock and unlock reach connected sites only, and timeouts keep
 * their code on the way to the page.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";
import type { WalletAccount } from "../../state/types";
import { TimeoutError } from "../../utils/timeout";

const indexer = vi.hoisted(() => ({ getAccountSummary: vi.fn() }));
vi.mock("../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/indexer")>()),
  getIndexer: async () => indexer,
}));

const ORIGIN = "https://dapp.example";
const TAB = { id: 7, url: `${ORIGIN}/`, title: "Dapp" };
const STRANGER_TAB = { id: 8, url: "https://unconnected.example/", title: "Stranger" };
const account: WalletAccount = {
  id: "a",
  label: "a",
  btcAddress: "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj",
  publicKeyHex: "02" + "aa".repeat(32),
  archAddress: "arch-a",
  kind: "turnkey",
  turnkeyResourceId: "a",
  organizationId: "org",
  authMethod: "passkey",
  createdAt: 1,
};

const event = () => {
  const listeners: Array<(...args: any[]) => any> = [];
  return { listeners, addListener: (l: (...args: any[]) => any) => listeners.push(l) };
};

async function bootWorker() {
  const onMessage = event();
  const onAlarm = event();
  const sendToTab = vi.fn(async (_tabId: number, _message: any) => {});
  Object.assign(chrome, {
    action: { onClicked: event(), setPopup: async () => {} },
    alarms: { create() {}, clear: async () => true, onAlarm },
    runtime: {
      id: "ext",
      getURL: (path: string) => `chrome-extension://ext${path}`,
      onMessage,
      onInstalled: event(),
      getPlatformInfo: async () => ({}),
    },
    windows: { create: async () => ({ id: 5 }), get: async () => ({}), remove: async () => {}, onRemoved: event() },
    tabs: { query: async () => [TAB, STRANGER_TAB], sendMessage: sendToTab },
  });
  vi.stubGlobal("self", new EventTarget());
  vi.stubGlobal("defineBackground", (main: () => void) => main());
  vi.resetModules();
  const { keystore } = await import("../../crypto/keystore");
  await keystore.seal(
    "correct horse",
    walletState({ accounts: [account], activeAccountId: "a", network: "testnet4" }),
  );
  await import("../../../entrypoints/background");
  const { pendingRequestsStore } = await import("../pending-requests");

  const send = (message: object, sender: object) =>
    new Promise<any>((resolve) => onMessage.listeners[0](message, sender, resolve));
  const fromDapp = (type: string, id = type) => send({ type, id }, { id: "ext", tab: TAB });
  const fromApprove = (message: object) => send(message, { id: "ext", url: "chrome-extension://ext/popup.html" });
  /** The answer the worker pushed to the tab for `requestId`. */
  const answerTo = async (requestId: string) => {
    const find = () => sendToTab.mock.calls.find(([, m]) => m.requestId === requestId)?.[1].response;
    await vi.waitFor(() => expect(find()).toBeDefined());
    return find();
  };
  const connect = async () => {
    const { requestId } = await fromDapp("CONNECT");
    await fromApprove({
      type: "APPROVE_CONNECT",
      requestId,
      accountId: "a",
      account: { address: account.btcAddress, publicKey: account.publicKeyHex, archAddress: "arch-a", kind: "turnkey" },
    });
    return answerTo(requestId);
  };
  const runAlarm = (name: string) => onAlarm.listeners[0]({ name });
  const runGc = () => runAlarm("arch-wallet-pending-gc");
  const vault = (method: string, ...args: unknown[]) => fromApprove({ type: "WALLET_VAULT", method, args });
  /** `[tabId, event]` for each event pushed to a tab since the last call. */
  const events = () =>
    sendToTab.mock.calls.splice(0).flatMap(([tabId, m]) => (m.event ? [[tabId, m.event]] : []));
  return { send, fromDapp, connect, answerTo, runAlarm, runGc, vault, events, pendingRequestsStore };
}

// One worker for the file, as the browser runs one.
let worker: Awaited<ReturnType<typeof bootWorker>>;
beforeAll(async () => {
  stubExtensionStorage();
  stubWebLocks();
  worker = await bootWorker();
});
afterEach(() => vi.useRealTimers());

describe("connect()", () => {
  it("answers with the active network beside the existing fields", async () => {
    expect(await worker.connect()).toEqual({
      success: true,
      data: {
        address: account.btcAddress,
        publicKey: account.publicKeyHex,
        archAddress: "arch-a",
        kind: "turnkey",
        network: "testnet4",
      },
    });
  });

  it("leaves getAccount() answering as before", async () => {
    await worker.connect();

    expect(await worker.fromDapp("GET_ACCOUNT")).toEqual({
      id: "GET_ACCOUNT",
      success: true,
      data: { address: account.btcAddress, publicKey: account.publicKeyHex, archAddress: "arch-a", kind: "turnkey" },
    });
  });
});

describe("lock and unlock", () => {
  const heard = async (event: string) => {
    const seen: unknown[] = [];
    await vi.waitFor(() => expect((seen.push(...worker.events()), seen)).toContainEqual([TAB.id, event]));
    return seen;
  };

  it("reach the connected tab, from a wallet page or the auto-lock alarm, and no other tab", async () => {
    await worker.connect();
    worker.events();

    expect(await worker.vault("lock")).toMatchObject({ ok: true });
    expect(await heard("lock")).toEqual([[TAB.id, "lock"]]);

    expect(await worker.vault("unlock", "correct horse")).toMatchObject({ ok: true });
    expect(await heard("unlock")).toEqual([[TAB.id, "unlock"]]);

    await worker.runAlarm("arch-wallet-auto-lock");
    expect(await heard("lock")).toEqual([[TAB.id, "lock"]]);

    await worker.vault("unlock", "correct horse");
    await heard("unlock");
  });
});

describe("timeouts reaching the page", () => {
  it("mark a balance read that timed out", async () => {
    await worker.connect();
    indexer.getAccountSummary.mockRejectedValue(new TimeoutError("slow"));

    expect(await worker.fromDapp("GET_BALANCE")).toMatchObject({ success: false, code: "TIMEOUT" });

    indexer.getAccountSummary.mockRejectedValue(new Error("boom"));
    const failed = await worker.fromDapp("GET_BALANCE");
    expect(failed.success).toBe(false);
    expect(failed).not.toHaveProperty("code");
  });

  it("mark a request nobody answered in time", async () => {
    const { requestId } = await worker.fromDapp("CONNECT");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60 * 60_000);

    await worker.runGc();

    expect(await worker.answerTo(requestId)).toEqual({ success: false, error: "Request expired", code: "TIMEOUT" });
  });

  it("do not invite a retry of an expired transfer that may have been sent", async () => {
    await worker.pendingRequestsStore.set({
      id: "transfer-1",
      type: "SEND_TRANSFER",
      origin: ORIGIN,
      payload: {},
      createdAt: 0,
      sourceTabId: TAB.id,
      inFlight: { claimId: "c", submitting: true, startedAt: 0 },
    } as never);

    await worker.runGc();

    const answer = await worker.answerTo("transfer-1");
    expect(answer.error).toMatch(/may have been sent/);
    expect(answer).not.toHaveProperty("code");
  });
});
