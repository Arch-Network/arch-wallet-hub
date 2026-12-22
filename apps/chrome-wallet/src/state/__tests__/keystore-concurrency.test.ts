/**
 * Several extension contexts changing the encrypted state at once. Real
 * encryption and real module copies per context; see extension-realms.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../types";
import { loadRealm, stubExtensionStorage, stubWebLocks, walletAccount, walletState } from "./extension-realms";

const PASSWORD = "correct horse";
const KEYSTORE = "arch_wallet_keystore";
const SITE = "https://dapp.example";

type Realm = Awaited<ReturnType<typeof loadRealm>>;

describe("encrypted state written from several contexts", () => {
  let storage: ReturnType<typeof stubExtensionStorage>;
  let locks: ReturnType<typeof stubWebLocks>;
  let popup: Realm;
  let sidePanel: Realm;
  let worker: Realm;

  beforeEach(async () => {
    storage = stubExtensionStorage();
    locks = stubWebLocks();
    [popup, sidePanel, worker] = [await loadRealm(), await loadRealm(), await loadRealm()];
    await popup.keystore.seal(PASSWORD, walletState());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** What a user would get after typing the password in a new window. */
  const stored = async (password = PASSWORD) =>
    (await (await loadRealm()).keystore.readWithPassword(password)) as AppState;
  const site = (origin: string) => ({ origin, connectedAt: 1, accountId: "a" });

  it("keeps every change made at the same time", async () => {
    const contact = (address: string) => ({ address, network: "testnet4" as const, label: address });
    await Promise.all([
      popup.walletStore.setNetwork("mainnet"),
      worker.walletStore.connectSite(SITE, site(SITE)),
      sidePanel.walletStore.upsertContact(contact("one")),
      popup.walletStore.upsertContact(contact("two")),
      worker.walletStore.connectSite("https://other.example", site("https://other.example")),
      sidePanel.walletStore.setAutoLockMinutes(42),
      popup.walletStore.addAccount(walletAccount("b")),
    ]);

    const state = await stored();
    expect(state.network).toBe("mainnet");
    expect(Object.keys(state.connectedSites).sort()).toEqual([SITE, "https://other.example"]);
    expect(state.contacts.map((c) => c.address).sort()).toEqual(["one", "two"]);
    expect(state.autoLockMinutes).toBe(42);
    expect(state.accounts.map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("counts every use of a recipient", async () => {
    const recipient = { address: "tb1qfriend", asset: "btc" as const, network: "testnet4" as const };
    const realms = [popup, sidePanel, worker];
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => realms[i % 3].walletStore.addRecentRecipient(recipient)),
    );
    expect((await stored()).recentRecipients).toMatchObject([{ address: "tb1qfriend", useCount: 12 }]);
  });

  it("reads the state only once it holds the lock", async () => {
    let release!: () => void;
    const held = popup.withKeystoreLock(() => new Promise<void>((resolve) => (release = resolve)));
    const waiting = worker.walletStore.setAutoLockMinutes(42);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(storage.local.area.get).not.toHaveBeenCalledWith(KEYSTORE);

    release();
    await Promise.all([held, waiting]);
    expect((await stored()).autoLockMinutes).toBe(42);
  });

  it("lets the next change through after one fails", async () => {
    storage.local.area.set.mockRejectedValueOnce(new Error("quota exceeded"));
    const failed = popup.walletStore.setAutoLockMinutes(1);
    const next = worker.walletStore.setAutoLockMinutes(2);
    await expect(failed).rejects.toThrow("quota exceeded");
    await next;
    expect((await stored()).autoLockMinutes).toBe(2);
  });

  it("doesn't write at all when the lock is refused", async () => {
    const before = structuredClone(storage.local.data[KEYSTORE]);
    locks.mockRejectedValueOnce(new Error("lock manager is gone"));
    await expect(popup.walletStore.setNetwork("mainnet")).rejects.toThrow("lock manager is gone");
    expect(storage.local.data[KEYSTORE]).toEqual(before);
  });

  it("keeps changes made during a password change, readable with the new password", async () => {
    // Every context has the old key cached.
    await Promise.all([popup, sidePanel, worker].map((r) => r.keystore.read()));
    await Promise.all([
      sidePanel.walletStore.setAutoLockMinutes(7),
      popup.walletStore.changePassword(PASSWORD, "battery staple"),
      worker.walletStore.connectSite(SITE, site(SITE)),
      sidePanel.walletStore.setNetwork("mainnet"),
    ]);

    const state = await stored("battery staple");
    expect(state.autoLockMinutes).toBe(7);
    expect(state.network).toBe("mainnet");
    expect(Object.keys(state.connectedSites)).toEqual([SITE]);
    await expect(stored(PASSWORD)).rejects.toMatchObject({ name: "WrongPasswordError" });
    // And nobody was locked out by it.
    expect(await worker.keystore.read()).toMatchObject({ autoLockMinutes: 7 });
    expect(await popup.keystore.isUnlocked()).toBe(true);
  });

  it("a password change doesn't unlock a wallet that was locked meanwhile", async () => {
    const changing = popup.walletStore.changePassword(PASSWORD, "battery staple");
    await worker.walletStore.lock();
    await changing;
    expect(await popup.keystore.isUnlocked()).toBe(false);
    expect(await stored("battery staple")).toMatchObject({ activeAccountId: "a" });
  });

  it("a wiped wallet isn't brought back by a write in progress", async () => {
    const results = await Promise.allSettled([
      worker.walletStore.connectSite(SITE, site(SITE)),
      popup.walletStore.forgetAccount("a"),
      worker.walletStore.setAutoLockMinutes(9),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    expect(storage.local.data[KEYSTORE]).toBeUndefined();
  });

  it("switching to an account another window just removed changes nothing", async () => {
    await popup.walletStore.addAccount(walletAccount("b"));
    await popup.walletStore.setActiveAccount("a");
    await Promise.all([popup.walletStore.forgetAccount("b"), sidePanel.walletStore.setActiveAccount("b")]);
    expect(await stored()).toMatchObject({ activeAccountId: "a", accounts: [{ id: "a" }] });
  });

  it("saving a migrated state keeps a change made after it was read", async () => {
    const old = { ...walletState(), schemaVersion: 1 };
    await popup.keystore.seal(PASSWORD, old);
    await Promise.all([
      popup.walletStore.getState(),
      worker.walletStore.connectSite(SITE, site(SITE)),
      sidePanel.walletStore.getActiveAccount(),
      sidePanel.walletStore.setAutoLockMinutes(33),
    ]);
    const state = await stored();
    expect(state.schemaVersion).toBeGreaterThan(1);
    expect(Object.keys(state.connectedSites)).toEqual([SITE]);
    expect(state.autoLockMinutes).toBe(33);
  });

  it("without Web Locks, changes in one context still take turns", async () => {
    vi.stubGlobal("navigator", {});
    await Promise.all([
      popup.walletStore.setNetwork("mainnet"),
      popup.walletStore.setAutoLockMinutes(42),
      popup.walletStore.connectSite(SITE, site(SITE)),
      expect(popup.walletStore.setHubConfig("https://hub.evil.example", "")).rejects.toThrow(),
      popup.walletStore.addAccount(walletAccount("b")),
    ]);
    const state = await stored();
    expect(state).toMatchObject({ network: "mainnet", autoLockMinutes: 42 });
    expect(Object.keys(state.connectedSites)).toEqual([SITE]);
    expect(state.accounts).toHaveLength(2);
  });
});
