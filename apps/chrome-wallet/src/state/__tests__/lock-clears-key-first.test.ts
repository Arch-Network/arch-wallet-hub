import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRealm, stubExtensionStorage, stubWebLocks, walletState } from "./extension-realms";

const SESSION_KEY = "arch_wallet_session_key";
const HUB_TOKENS = "arch-wallet:hub-session-tokens";
const never = () => new Promise<never>(() => {});

describe("Lock clears the encryption key before any cleanup", () => {
  let storage: ReturnType<typeof stubExtensionStorage>;
  let realm: Awaited<ReturnType<typeof loadRealm>>;

  beforeEach(async () => {
    storage = stubExtensionStorage();
    stubWebLocks();
    realm = await loadRealm();
    await realm.keystore.seal("correct horse", walletState());
    expect(await realm.keystore.isUnlocked()).toBe(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is locked while the session cleanup hangs", async () => {
    vi.spyOn(realm.sessionManager, "close").mockImplementation(never);
    let finished = false;
    void realm.walletStore.lock().then(() => (finished = true));

    await vi.waitFor(() => expect(storage.session.data[SESSION_KEY]).toBeUndefined());
    expect(await realm.keystore.isUnlocked()).toBe(false);
    expect(await realm.keystore.read()).toBeNull();
    await expect(realm.walletStore.setNetwork("mainnet")).rejects.toMatchObject({ name: "KeystoreLockedError" });
    expect(finished).toBe(false);
  });

  it("asks for the key's removal before it starts the session cleanup", async () => {
    const close = vi.spyOn(realm.sessionManager, "close").mockResolvedValue();
    await realm.walletStore.lock();
    const removals = storage.session.area.remove.mock;
    expect(removals.calls[0]).toEqual([SESSION_KEY]);
    expect(removals.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
  });

  it("locks and still drops the Hub tokens when the session cleanup fails", async () => {
    storage.session.data[HUB_TOKENS] = { token: "t" };
    vi.spyOn(realm.sessionManager, "close").mockRejectedValue(new Error("IndexedDB is gone"));
    await expect(realm.walletStore.lock()).resolves.toBeUndefined();
    expect(await realm.keystore.isUnlocked()).toBe(false);
    expect(storage.session.data).toEqual({});
  });

  it("doesn't wait for a write another context holds the lock for", async () => {
    void realm.withKeystoreLock(never);
    await realm.walletStore.lock();
    expect(await realm.keystore.isUnlocked()).toBe(false);
  });

  it("a key being loaded as Lock happens isn't cached afterwards", async () => {
    const popup = await loadRealm(); // nothing cached yet
    const read = storage.session.area.get.getMockImplementation()!;
    let answer!: () => void;
    storage.session.area.get.mockImplementationOnce(async (keys) => {
      const result = await read(keys);
      await new Promise<void>((resolve) => (answer = resolve));
      return result;
    });
    const loading = popup.keystore.isUnlocked();
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));

    await popup.walletStore.lock();
    answer();

    expect(await loading).toBe(false);
    expect(await popup.keystore.read()).toBeNull();
  });
});
