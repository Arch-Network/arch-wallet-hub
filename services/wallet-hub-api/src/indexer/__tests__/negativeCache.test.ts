import { describe, expect, it } from "vitest";
import { createNegativeCache, rpcParamsHash } from "../negativeCache.js";

describe("createNegativeCache", () => {
  it("caches failures for the TTL and counts down retryAfterSeconds", () => {
    let now = 1_000_000;
    const cache = createNegativeCache({ ttlMs: 45_000, maxEntries: 10, now: () => now });

    expect(cache.get("k")).toBeNull();
    expect(cache.set("k", { upstreamStatus: 500, message: "boom" })).toBe(45);

    expect(cache.get("k")).toMatchObject({
      upstreamStatus: 500,
      message: "boom",
      retryAfterSeconds: 45,
    });

    now += 14_200;
    expect(cache.get("k")?.retryAfterSeconds).toBe(31);

    now += 30_799;
    expect(cache.get("k")?.retryAfterSeconds).toBe(1);

    now += 1;
    expect(cache.get("k")).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it("evicts the oldest entry past maxEntries and refreshes recency on overwrite", () => {
    let now = 1_000_000;
    const cache = createNegativeCache({ ttlMs: 30_000, maxEntries: 2, now: () => now });

    cache.set("a", { upstreamStatus: 500, message: "a" });
    cache.set("b", { upstreamStatus: 503, message: "b" });
    // Overwriting "a" makes "b" the oldest entry.
    cache.set("a", { upstreamStatus: 502, message: "a2" });
    cache.set("c", { upstreamStatus: 500, message: "c" });

    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")?.message).toBe("a2");
    expect(cache.get("c")?.message).toBe("c");
    expect(cache.size()).toBe(2);
  });
});

describe("rpcParamsHash", () => {
  it("hashes equivalent objects regardless of key order and separates distinct params", () => {
    expect(rpcParamsHash({ a: 1, b: [2, 3] })).toBe(rpcParamsHash({ b: [2, 3], a: 1 }));
    expect(rpcParamsHash(["addr1"])).not.toBe(rpcParamsHash(["addr2"]));
    expect(rpcParamsHash(undefined)).toBe(rpcParamsHash(null));
  });
});
