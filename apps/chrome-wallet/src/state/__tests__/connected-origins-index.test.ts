import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTED_ORIGINS_INDEX_KEY,
  clearConnectedOriginsIndex,
  isOriginInConnectedIndex,
  syncConnectedOriginsIndex,
} from "../connected-origins-index";
import { walletStore } from "../wallet-store";
import { provideVault } from "../vault-client";
import { walletVault } from "../wallet-vault";
import { keystore } from "../../crypto/keystore";
import { DEFAULT_SITE_PERMISSIONS, DEFAULT_STATE, type AppState } from "../types";

provideVault(walletVault);

function stubLocalStorage() {
  const local: Record<string, unknown> = {};
  const area = {
    get: vi.fn(async (key: string) => (key in local ? { [key]: structuredClone(local[key]) } : {})),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(local, structuredClone(items));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete local[k];
    }),
  };
  vi.stubGlobal("chrome", { storage: { local: area } });
  return { local, area };
}

const A = "https://a.example";
const B = "https://b.example";

describe("connected origins index", () => {
  let storage: ReturnType<typeof stubLocalStorage>;
  beforeEach(() => {
    storage = stubLocalStorage();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("answers null before anything has been written", async () => {
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });

  it("answers membership for connected origins only", async () => {
    await syncConnectedOriginsIndex([A]);
    expect(await isOriginInConnectedIndex(A)).toBe(true);
    expect(await isOriginInConnectedIndex(B)).toBe(false);
    // Origin matching is exact: a lookalike or other scheme isn't in.
    expect(await isOriginInConnectedIndex("http://a.example")).toBe(false);
    expect(await isOriginInConnectedIndex("https://a.example.evil.test")).toBe(false);
  });

  it("does not store origins as plain text", async () => {
    await syncConnectedOriginsIndex([A, B]);
    const raw = JSON.stringify(storage.local[CONNECTED_ORIGINS_INDEX_KEY]);
    expect(raw).not.toContain("a.example");
    expect(raw).not.toContain("b.example");
  });

  it("follows disconnects and skips unchanged writes", async () => {
    await syncConnectedOriginsIndex([A, B]);
    await syncConnectedOriginsIndex([B, A]);
    expect(storage.area.set).toHaveBeenCalledTimes(1);
    await syncConnectedOriginsIndex([B]);
    expect(await isOriginInConnectedIndex(A)).toBe(false);
    expect(await isOriginInConnectedIndex(B)).toBe(true);
  });

  it("applies queued writes in order", async () => {
    void syncConnectedOriginsIndex([A]);
    void syncConnectedOriginsIndex([A, B]);
    void syncConnectedOriginsIndex([B]);
    expect(await isOriginInConnectedIndex(A)).toBe(false);
    expect(await isOriginInConnectedIndex(B)).toBe(true);
  });

  it("reads a malformed index as missing", async () => {
    storage.local[CONNECTED_ORIGINS_INDEX_KEY] = { v: 1, digests: [A] };
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });

  it("clear removes it", async () => {
    await syncConnectedOriginsIndex([A]);
    await clearConnectedOriginsIndex();
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });

  it("serializes writes across separate module realms via navigator.locks", async () => {
    // FIFO Web Locks stand-in shared by two independent extension contexts
    // (e.g., service worker and popup), each with its own in-memory `writes` queue.
    let tail: Promise<unknown> = Promise.resolve();
    const locks = {
      request: vi.fn((_name: string, _opts: unknown, cb: () => Promise<unknown>) => {
        const next = tail.then(cb, cb);
        tail = next.catch(() => undefined);
        return next;
      }),
    };
    vi.stubGlobal("navigator", { locks });

    vi.resetModules();
    const realm1 = await import("../connected-origins-index");
    vi.resetModules();
    const realm2 = await import("../connected-origins-index");

    // Slow down the first SHA-256 call so without cross-context locking
    // realm2's clear would finish first and realm1's late write would resurrect A.
    const realDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    let releaseFirstDigest!: () => void;
    const firstDigestPaused = new Promise<void>((r) => {
      releaseFirstDigest = r;
    });
    let digestCalls = 0;
    vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (alg, data) => {
      digestCalls += 1;
      if (digestCalls === 1) await firstDigestPaused;
      return realDigest(alg, data);
    });

    const p1 = realm1.syncConnectedOriginsIndex([A]);
    // Yield so realm1 enters the lock and blocks inside digestOrigin.
    await new Promise((r) => setTimeout(r, 10));
    const p2 = realm2.clearConnectedOriginsIndex();
    releaseFirstDigest();
    await Promise.all([p1, p2]);

    expect(await realm2.isOriginInConnectedIndex(A)).toBeNull();
    expect(locks.request).toHaveBeenCalled();
  });
});

describe("wallet store keeps the index in sync", () => {
  let stored: AppState;
  beforeEach(() => {
    stubLocalStorage();
    stored = { ...DEFAULT_STATE, initialized: true, connectedSites: {} };
    vi.spyOn(keystore, "read").mockImplementation(async () => structuredClone(stored));
    vi.spyOn(keystore, "write").mockImplementation(async (s) => {
      stored = structuredClone(s as AppState);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const site = (origin: string) => ({
    origin,
    connectedAt: 1,
    accountId: "acct",
    permissions: { ...DEFAULT_SITE_PERMISSIONS },
  });

  it("adds on connect and drops on disconnect", async () => {
    await walletStore.connectSite(A, site(A));
    expect(await isOriginInConnectedIndex(A)).toBe(true);
    await walletStore.disconnectSite(A);
    expect(await isOriginInConnectedIndex(A)).toBe(false);
  });

  it("builds the index on unlock for wallets connected before it existed", async () => {
    stored.connectedSites = { [B]: site(B) };
    vi.spyOn(keystore, "unlock").mockImplementation(async () => structuredClone(stored));
    expect(await isOriginInConnectedIndex(B)).toBeNull();
    await walletStore.unlock("pw");
    expect(await isOriginInConnectedIndex(B)).toBe(true);
  });

  it("forgets the index when the wallet is reset", async () => {
    await walletStore.connectSite(A, site(A));
    vi.spyOn(keystore, "wipe").mockResolvedValue(undefined);
    await walletStore.reset();
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });

  it("forgets the index when forgetting the last account wipes the wallet", async () => {
    const account = {
      id: "acct-only",
      label: "Wallet 1",
      btcAddress: "tb1p000",
      publicKeyHex: "02",
      kind: "turnkey" as const,
      turnkeyResourceId: "res-1",
      organizationId: "org-1",
      authMethod: "email" as const,
      createdAt: 1,
    };
    stored.accounts = [account];
    stored.activeAccountId = account.id;
    await walletStore.connectSite(A, site(A));
    expect(await isOriginInConnectedIndex(A)).toBe(true);

    vi.spyOn(keystore, "wipe").mockResolvedValue(undefined);
    await walletStore.forgetAccount(account.id);
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });

  it("clears any stale index on completeOnboarding", async () => {
    await syncConnectedOriginsIndex([A]);
    expect(await isOriginInConnectedIndex(A)).toBe(true);
    vi.spyOn(keystore, "seal").mockResolvedValue(undefined);
    await walletStore.completeOnboarding("pw", {
      id: "acct-new",
      label: "Fresh",
      btcAddress: "tb1p111",
      publicKeyHex: "02",
      kind: "turnkey",
      turnkeyResourceId: "res-2",
      organizationId: "org-2",
      authMethod: "email",
      createdAt: 1,
    });
    expect(await isOriginInConnectedIndex(A)).toBeNull();
  });
});
