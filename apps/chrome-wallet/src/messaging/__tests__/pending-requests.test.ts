import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_REQUEST_KEY_PREFIX, pendingRequestsStore } from "../pending-requests";
import { PENDING_REQUEST_TTL_MS } from "../request-timing";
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
    await Promise.all([pendingRequestsStore.update("a", { approvalTabId: 7 }), pendingRequestsStore.set(req("b"))]);
    expect((await pendingRequestsStore.get("a"))?.approvalTabId).toBe(7);
    expect(await pendingRequestsStore.get("b")).not.toBeNull();
  });

  it("does not bring a removed request back through a racing update", async () => {
    await pendingRequestsStore.set(req("a"));
    const [, updated] = await Promise.all([
      pendingRequestsStore.remove("a"),
      pendingRequestsStore.update("a", { approvalTabId: 3 }),
    ]);
    expect(updated).toBeNull();
    expect(await pendingRequestsStore.get("a")).toBeNull();
    expect(Object.keys(storage.data)).toEqual([]);
  });

  it("update on an unknown id writes nothing", async () => {
    expect(await pendingRequestsStore.update("missing", { approvalTabId: 1 })).toBeNull();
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
    storage.data.arch_wallet_unlocked = true;
    await pendingRequestsStore.set(req("a"));
    await pendingRequestsStore.set(req("b"));
    await pendingRequestsStore.clearAll();
    expect(storage.data).toEqual({ arch_wallet_unlocked: true });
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

  describe("claim", () => {
    const claim = (claimId: string, submitting = false, now?: number) =>
      pendingRequestsStore.claim("a", claimId, submitting, now);

    it("goes to only one of several concurrent claims", async () => {
      await pendingRequestsStore.set(req("a"));
      const results = await Promise.all(["one", "two", "three", "four"].map((id) => claim(id)));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual(Array(3).fill({ ok: false, reason: "in-flight" }));
    });

    it("lets its holder, and nobody else, go on to submit", async () => {
      await pendingRequestsStore.set(req("a"));
      await claim("one");
      expect(await claim("two", true)).toEqual({ ok: false, reason: "in-flight" });
      expect(await pendingRequestsStore.authorize("a", "two", { refundable: true })).toBe(false);
      expect(await claim("one", true)).toEqual({ ok: false, reason: "unauthorized" });
      expect(await pendingRequestsStore.authorize("a", "one", { refundable: true })).toBe(true);
      expect(await claim("one", true)).toEqual({ ok: true });
      expect((await pendingRequestsStore.get("a"))?.inFlight).toEqual({
        claimId: "one",
        submitting: true,
        authorized: true,
      });
      expect(await claim("two")).toEqual({ ok: false, reason: "in-flight" });
    });

    it("refuses an expired request, even to the holder about to submit", async () => {
      const createdAt = Date.now();
      await pendingRequestsStore.set(req("a", { createdAt }));
      expect(await claim("one", false, createdAt + PENDING_REQUEST_TTL_MS)).toEqual({ ok: true });
      expect(await claim("one", true, createdAt + PENDING_REQUEST_TTL_MS + 1)).toEqual({ ok: false, reason: "expired" });
      expect((await pendingRequestsStore.get("a"))?.inFlight?.submitting).toBe(false);
    });

    it("loses to an answer given first", async () => {
      await pendingRequestsStore.set(req("a"));
      await claim("one");
      const [taken, submit] = await Promise.all([pendingRequestsStore.take("a"), claim("one", true)]);
      expect(taken?.id).toBe("a");
      expect(submit).toEqual({ ok: false, reason: "unavailable" });
      expect(storage.data).toEqual({});
    });

    it("can be taken again once its holder releases it", async () => {
      await pendingRequestsStore.set(req("a"));
      await claim("one");
      await pendingRequestsStore.release("a", "two");
      expect(await claim("two")).toEqual({ ok: false, reason: "in-flight" });
      await pendingRequestsStore.release("a", "one");
      expect(await pendingRequestsStore.get("a")).not.toHaveProperty("inFlight");
      expect(await claim("two")).toEqual({ ok: true });
    });

    it("can be refunded until something is signed for it", async () => {
      await pendingRequestsStore.set(req("a"));
      await claim("one");
      expect(await pendingRequestsStore.markSigned("a", "one")).toBe(false);
      await pendingRequestsStore.authorize("a", "one", { refundable: true });
      expect(await pendingRequestsStore.release("a", "one")).toMatchObject({ claimId: "one", refundable: true });

      await claim("two");
      await pendingRequestsStore.authorize("a", "two", { refundable: true });
      expect(await pendingRequestsStore.markSigned("a", "two")).toBe(true);
      expect(await pendingRequestsStore.release("a", "two")).not.toHaveProperty("refundable");
    });

    it("isn't granted when it can't be stored", async () => {
      await pendingRequestsStore.set(req("a"));
      storage.session.set.mockRejectedValueOnce(new Error("quota exceeded"));
      expect(await claim("one")).toEqual({ ok: false, reason: "unavailable" });
      expect(await claim("two")).toEqual({ ok: true });
    });
  });
});
