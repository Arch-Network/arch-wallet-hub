import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_REQUEST_KEY_PREFIX, pendingRequestsStore } from "../pending-requests";
import type { PendingRequest } from "../types";

/**
 * chrome.storage.session stand-in whose get/set/remove resolve after a
 * random delay, the way real storage calls interleave across awaits.
 */
function stubSessionStorage() {
  const data: Record<string, unknown> = {};
  const tick = () => new Promise<void>((r) => setTimeout(r, Math.floor(Math.random() * 5)));
  const session = {
    get: vi.fn(async (keys: string | string[] | null) => {
      await tick();
      if (keys === null) return structuredClone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      await tick();
      Object.assign(data, structuredClone(items));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      await tick();
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    }),
  };
  vi.stubGlobal("chrome", { storage: { session } });
  return { data, session };
}

function req(id: string, extra: Partial<PendingRequest> = {}): PendingRequest {
  return { id, type: "SIGN_MESSAGE", origin: "https://dapp.example", createdAt: Date.now(), ...extra };
}

describe("pendingRequestsStore", () => {
  let storage: ReturnType<typeof stubSessionStorage>;
  beforeEach(() => {
    storage = stubSessionStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps every request when many are stored at once", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `r${i}`);
    await Promise.all(ids.map((id) => pendingRequestsStore.set(req(id))));
    const listed = (await pendingRequestsStore.list()).map((r) => r.id).sort();
    expect(listed).toEqual([...ids].sort());
  });

  it("keeps both requests when a set races an update of another request", async () => {
    await pendingRequestsStore.set(req("a"));
    await Promise.all([pendingRequestsStore.update("a", { windowId: 7 }), pendingRequestsStore.set(req("b"))]);
    expect((await pendingRequestsStore.get("a"))?.windowId).toBe(7);
    expect(await pendingRequestsStore.get("b")).not.toBeNull();
  });

  it("does not bring a removed request back through a racing update", async () => {
    await pendingRequestsStore.set(req("a"));
    const [, updated] = await Promise.all([
      pendingRequestsStore.remove("a"),
      pendingRequestsStore.update("a", { windowId: 3 }),
    ]);
    expect(updated).toBeNull();
    expect(await pendingRequestsStore.get("a")).toBeNull();
    expect(Object.keys(storage.data)).toEqual([]);
  });

  it("update on an unknown id writes nothing", async () => {
    expect(await pendingRequestsStore.update("missing", { windowId: 1 })).toBeNull();
    expect(storage.session.set).not.toHaveBeenCalled();
  });

  it("take hands a request to only one of several callers", async () => {
    await pendingRequestsStore.set(req("a", { sourceTabId: 4 }));
    const results = await Promise.all([
      pendingRequestsStore.take("a"),
      pendingRequestsStore.take("a"),
      pendingRequestsStore.take("a"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.sourceTabId).toBe(4);
    expect(await pendingRequestsStore.get("a")).toBeNull();
  });

  it("take respects an optional predicate without removing non-matching requests", async () => {
    await pendingRequestsStore.set(req("a", { type: "SIGN_MESSAGE" }));
    expect(await pendingRequestsStore.take("a", (r) => r.type === "CONNECT")).toBeNull();
    expect(await pendingRequestsStore.get("a")).not.toBeNull();
    expect((await pendingRequestsStore.take("a", (r) => r.type === "SIGN_MESSAGE"))?.id).toBe("a");
    expect(await pendingRequestsStore.get("a")).toBeNull();
  });

  it("stores each request under its own key", async () => {
    await pendingRequestsStore.set(req("a"));
    expect(Object.keys(storage.data)).toEqual([`${PENDING_REQUEST_KEY_PREFIX}a`]);
  });

  it("clearAll removes requests and the old single-map entry, but nothing else", async () => {
    storage.data.arch_wallet_pending_requests = { old: req("old") };
    storage.data.arch_wallet_session_key = "kek";
    await pendingRequestsStore.set(req("a"));
    await pendingRequestsStore.set(req("b"));
    await pendingRequestsStore.clearAll();
    expect(storage.data).toEqual({ arch_wallet_session_key: "kek" });
  });

  it("dropLegacyMap removes only the old single-map entry", async () => {
    storage.data.arch_wallet_pending_requests = { old: req("old") };
    await pendingRequestsStore.set(req("a"));
    await pendingRequestsStore.dropLegacyMap();
    expect(Object.keys(storage.data)).toEqual([`${PENDING_REQUEST_KEY_PREFIX}a`]);
  });

  it("keeps working after a storage call fails and reports failure to callers", async () => {
    storage.session.set.mockRejectedValueOnce(new Error("quota"));
    expect(await pendingRequestsStore.set(req("a"))).toBe(false);
    expect(await pendingRequestsStore.set(req("b"))).toBe(true);
    expect((await pendingRequestsStore.list()).map((r) => r.id)).toEqual(["b"]);
  });

  it("returns empty results without chrome.storage.session", async () => {
    vi.stubGlobal("chrome", {});
    expect(await pendingRequestsStore.set(req("a"))).toBe(false);
    expect(await pendingRequestsStore.get("a")).toBeNull();
    expect(await pendingRequestsStore.list()).toEqual([]);
  });
});
