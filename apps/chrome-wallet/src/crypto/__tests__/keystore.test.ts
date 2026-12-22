/**
 * Each extension context loads its own copy of every module. Two
 * `vi.resetModules()` imports model two contexts sharing one
 * `chrome.storage`.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

type Change = { oldValue?: unknown; newValue?: unknown };
type Listener = (changes: Record<string, Change>, areaName: string) => void;

function installChromeStorage() {
  const listeners: Listener[] = [];
  const fire = (changes: Record<string, Change>, areaName: string) => {
    if (Object.keys(changes).length > 0) listeners.forEach((l) => l(changes, areaName));
  };
  const makeArea = (areaName: string) => {
    const store = new Map<string, unknown>();
    return {
      async get(key: string | null) {
        if (key === null) return Object.fromEntries(store);
        return store.has(key) ? { [key]: store.get(key) } : {};
      },
      async set(items: Record<string, unknown>) {
        const changes: Record<string, Change> = {};
        for (const [k, v] of Object.entries(items)) {
          changes[k] = { oldValue: store.get(k), newValue: v };
          store.set(k, v);
        }
        fire(changes, areaName);
      },
      async remove(keys: string | string[]) {
        const changes: Record<string, Change> = {};
        for (const k of ([] as string[]).concat(keys)) {
          if (!store.has(k)) continue;
          changes[k] = { oldValue: store.get(k) };
          store.delete(k);
        }
        fire(changes, areaName);
      },
    };
  };
  (globalThis as any).chrome = {
    storage: {
      local: makeArea("local"),
      session: makeArea("session"),
      onChanged: { addListener: (l: Listener) => listeners.push(l) },
    },
  };
}

async function loadRealm() {
  vi.resetModules();
  return (await import("../keystore")).keystore;
}

describe("the encryption key", () => {
  beforeEach(() => {
    installChromeStorage();
  });

  it("never reaches chrome.storage, and can't be exported", async () => {
    const keystore = await loadRealm();
    const derive = vi.spyOn(crypto.subtle, "deriveKey");
    await keystore.seal("correct horse battery", { n: 1 });
    await keystore.unlock("correct horse battery");
    await keystore.changePassword("correct horse battery", "battery staple");

    expect(await chrome.storage.session.get(null)).toEqual({});
    expect(derive.mock.calls.length).toBeGreaterThan(0);
    for (const result of derive.mock.results) {
      const key = (await result.value) as CryptoKey;
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
    }
    derive.mockRestore();
  });

  it("isn't shared with another context, which stays locked", async () => {
    const serviceWorker = await loadRealm();
    const other = await loadRealm();
    await serviceWorker.seal("correct horse battery", { n: 1 });
    expect(await other.isUnlocked()).toBe(false);
    expect(await other.read()).toBeNull();
    await expect(other.write({ n: 2 })).rejects.toThrow(/locked/);
    expect(await serviceWorker.read()).toEqual({ n: 1 });
  });

  it("reports each lock and unlock once", async () => {
    const keystore = await loadRealm();
    const changes: boolean[] = [];
    keystore.onLockChange((unlocked) => changes.push(unlocked));
    await keystore.seal("correct horse battery", {});
    await keystore.unlock("correct horse battery");
    await keystore.lock();
    await keystore.lock();
    await keystore.unlock("correct horse battery");
    expect(changes).toEqual([true, false, true]);
  });
});

describe("readWithPassword", () => {
  const PHRASE = "a recovery phrase";

  beforeEach(() => {
    installChromeStorage();
  });

  it("needs the password even while the wallet is unlocked", async () => {
    const keystore = await loadRealm();
    await keystore.seal("correct horse", { localSeeds: { a: PHRASE } });
    expect(await keystore.isUnlocked()).toBe(true);
    await expect(keystore.readWithPassword("wrong horse")).rejects.toMatchObject({ name: "WrongPasswordError" });
    await expect(keystore.readWithPassword("")).rejects.toMatchObject({ name: "WrongPasswordError" });
    expect(await keystore.readWithPassword("correct horse")).toEqual({ localSeeds: { a: PHRASE } });
  });

  it("doesn't unlock a locked wallet", async () => {
    const keystore = await loadRealm();
    await keystore.seal("correct horse", {});
    await keystore.lock();
    await keystore.readWithPassword("correct horse");
    expect(await keystore.isUnlocked()).toBe(false);
  });

  it("is the only way to a stored seed", async () => {
    const keystore = await loadRealm();
    const { walletVault } = await import("../../state/wallet-vault");
    await keystore.seal("correct horse", { localSeeds: { a: PHRASE } });
    await expect(walletVault.getLocalSeed("a", "wrong horse")).rejects.toMatchObject({ name: "WrongPasswordError" });
    expect(await walletVault.getLocalSeed("a", "correct horse")).toBe(PHRASE);
    expect(await walletVault.getLocalSeed("other", "correct horse")).toBeNull();
  });
});
