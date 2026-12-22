import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPage, startWorker, stubExtensionStorage, stubWebLocks, walletState } from "./extension-realms";

const HUB_TOKENS = "arch-wallet:hub-session-tokens";
const never = () => new Promise<never>(() => {});

describe("Lock clears the encryption key before any cleanup", () => {
  let storage: ReturnType<typeof stubExtensionStorage>;
  let worker: Awaited<ReturnType<typeof startWorker>>;
  let page: Awaited<ReturnType<typeof openPage>>;

  beforeEach(async () => {
    storage = stubExtensionStorage();
    stubWebLocks();
    worker = await startWorker();
    page = await openPage();
    await worker.keystore.seal("correct horse", walletState());
    expect(await worker.keystore.isUnlocked()).toBe(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is locked while the session cleanup hangs", async () => {
    vi.spyOn(page.sessionManager, "close").mockImplementation(never);
    let finished = false;
    void page.walletStore.lock().then(() => (finished = true));

    await vi.waitFor(async () => expect(await worker.keystore.isUnlocked()).toBe(false));
    expect(await worker.keystore.read()).toBeNull();
    await expect(page.walletStore.setNetwork("mainnet")).rejects.toMatchObject({ name: "KeystoreLockedError" });
    expect(finished).toBe(false);
  });

  it("asks for the lock before it starts the session cleanup", async () => {
    const send = vi.mocked(chrome.runtime.sendMessage);
    send.mockClear();
    const close = vi.spyOn(page.sessionManager, "close").mockResolvedValue();
    await page.walletStore.lock();
    expect(send.mock.calls).toEqual([[expect.objectContaining({ method: "lock" })]]);
    expect(send.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
  });

  it("drops the key before anything is awaited", () => {
    void worker.keystore.lock();
    return expect(worker.keystore.isUnlocked()).resolves.toBe(false);
  });

  it("is reported when the service worker can't be reached, not shown as locked", async () => {
    vi.mocked(chrome.runtime.sendMessage).mockRejectedValue(new Error("gone"));
    await expect(page.walletStore.lock()).rejects.toThrow(/Unlock it again/);
  });

  it("locks and still drops the Hub tokens when the session cleanup fails", async () => {
    storage.session.data[HUB_TOKENS] = { token: "t" };
    vi.spyOn(page.sessionManager, "close").mockRejectedValue(new Error("IndexedDB is gone"));
    await expect(page.walletStore.lock()).resolves.toBeUndefined();
    expect(await worker.keystore.isUnlocked()).toBe(false);
    await vi.waitFor(() => expect(storage.session.data).toEqual({}));
  });

  it("doesn't wait for a write another context holds the lock for", async () => {
    void page.withKeystoreLock(never);
    await page.walletStore.lock();
    expect(await worker.keystore.isUnlocked()).toBe(false);
  });
});
