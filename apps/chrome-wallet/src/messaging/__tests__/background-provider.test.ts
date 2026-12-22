/**
 * The real service worker answering a dapp: `connect()` carries the
 * network, lock and unlock reach connected sites only, and timeouts keep
 * their code on the way to the page.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";
import type { WalletAccount } from "../../state/types";
import { TimeoutError } from "../../utils/timeout";
import { bootBackground, PASSWORD } from "./background-realm";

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

async function bootWorker() {
  const worker = await bootBackground(
    walletState({ accounts: [account], activeAccountId: "a", network: "testnet4" }),
    [TAB, STRANGER_TAB],
  );
  const fromDapp = (type: string, id = type) => worker.send({ type, id }, { id: "ext", tab: TAB });
  const connect = async () => {
    const { requestId } = await fromDapp("CONNECT");
    await worker.fromApprove({
      type: "APPROVE_CONNECT",
      requestId,
      accountId: "a",
      account: { address: account.btcAddress, publicKey: account.publicKeyHex, archAddress: "arch-a", kind: "turnkey" },
    });
    return worker.answerTo(requestId);
  };
  const runGc = () => worker.runAlarm("arch-wallet-pending-gc");
  /** `[tabId, event]` for each event pushed to a tab since the last call. */
  const events = () =>
    worker.sendToTab.mock.calls.splice(0).flatMap(([tabId, m]) => (m.event ? [[tabId, m.event]] : []));
  return { ...worker, fromDapp, connect, runGc, events };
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

    expect(await worker.vault("unlock", PASSWORD)).toMatchObject({ ok: true });
    expect(await heard("unlock")).toEqual([[TAB.id, "unlock"]]);

    await worker.runAlarm("arch-wallet-auto-lock");
    expect(await heard("lock")).toEqual([[TAB.id, "lock"]]);

    await worker.vault("unlock", PASSWORD);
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
