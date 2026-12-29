/** The Prime badge through the real service worker, with a portfolio read the test holds open. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootBackground, PASSWORD } from "../../messaging/__tests__/background-realm";
import { stubExtensionStorage, stubWebLocks, walletAccount, walletState } from "../../state/__tests__/extension-realms";
import type { PendingRequest } from "../../messaging/types";
import { PRIME_BADGE_ALARM, PRIME_GET_PORTFOLIO_MESSAGE } from "../types";

const reads = vi.hoisted(() => [] as Array<() => void>);

vi.mock("../client", () => ({
  ArchPrimeClient: class {
    clearCache() {}
    getPortfolio() {
      return new Promise((resolve) =>
        reads.push(() => resolve({ status: "ok", account: { marginRatioPct: 90, positions: [{ liquidationDistancePct: 2 }] } })),
      );
    }
  },
}));

const PAGE = { id: "ext", url: "chrome-extension://ext/popup.html" };

async function boot() {
  const worker = await bootBackground(
    walletState({ network: "mainnet", accounts: [walletAccount("a"), walletAccount("b")] }),
  );
  let text = "";
  const setBadgeText = vi.fn((badge: { text: string }) => void (text = badge.text));
  Object.assign(chrome.action, { setBadgeText, setBadgeBackgroundColor: () => {} });
  const { walletStore } = await import("../../state/wallet-store");
  // Answer whatever starting up read, so the reads below are the test's own.
  await settle();
  reads.splice(0).forEach((answer) => answer());
  await settle();
  text = "";
  setBadgeText.mockClear();
  return { ...worker, walletStore, setBadgeText, badgeText: () => text };
}

type Worker = Awaited<ReturnType<typeof boot>>;

const CHANGES: Array<[string, (worker: Worker) => Promise<unknown>]> = [
  ["lock", (worker) => worker.vault("lock")],
  ["lock and unlock", async (worker) => (await worker.vault("lock"), worker.keystore.unlock(PASSWORD))],
  ["a switch to testnet4", (worker) => worker.walletStore.setNetwork("testnet4")],
  ["an account switch", (worker) => worker.vault("setActiveAccount", "b")],
];

/** Lets the worker finish whatever the last step set off. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("a Prime read that outlives what it was read for", () => {
  beforeEach(() => {
    stubExtensionStorage();
    stubWebLocks();
    reads.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is badged when nothing changed", async () => {
    const worker = await boot();
    const done = worker.send({ type: PRIME_GET_PORTFOLIO_MESSAGE }, PAGE);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    reads.splice(0).forEach((answer) => answer());
    await done;
    expect(worker.badgeText()).toBe("!");
  });

  it.each(CHANGES)("isn't badged after %s, from a page's request", async (_name, change) => {
    const worker = await boot();
    void worker.send({ type: PRIME_GET_PORTFOLIO_MESSAGE }, PAGE);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const [held] = reads.splice(0);
    await change(worker);
    await settle();
    held!();
    await settle();
    expect(worker.setBadgeText).not.toHaveBeenCalledWith({ text: "!" });
  });

  it.each(CHANGES)("isn't badged after %s, from the alarm", async (_name, change) => {
    const worker = await boot();
    void worker.runAlarm(PRIME_BADGE_ALARM);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const [held] = reads.splice(0);
    await change(worker);
    await settle();
    held!();
    await settle();
    expect(worker.setBadgeText).not.toHaveBeenCalledWith({ text: "!" });
  });
});

describe("the badge while requests wait for an answer", () => {
  beforeEach(() => {
    stubExtensionStorage();
    stubWebLocks();
    reads.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  const request = (id: string): PendingRequest => ({
    id,
    type: "CONNECT",
    origin: "https://app.example",
    payload: {},
    createdAt: Date.now(),
  });

  it("counts them, holds Prime's badge back, and gives it back after the last one", async () => {
    const worker = await boot();
    await worker.pendingRequestsStore.set(request("1"));
    await settle();
    expect(worker.badgeText()).toBe("1");

    void worker.runAlarm(PRIME_BADGE_ALARM);
    await settle();
    reads.splice(0).forEach((answer) => answer());
    await settle();
    expect(worker.badgeText()).toBe("1");

    await worker.pendingRequestsStore.set(request("2"));
    await settle();
    expect(worker.badgeText()).toBe("2");

    await worker.pendingRequestsStore.remove("1");
    await worker.pendingRequestsStore.remove("2");
    await settle();
    expect(worker.badgeText()).toBe("");
    reads.splice(0).forEach((answer) => answer());
    await settle();
    expect(worker.badgeText()).toBe("!");
  });
});
