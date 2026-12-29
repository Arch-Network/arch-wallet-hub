import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPrimeShareValues, parseShareValues } from "../prime-share-value";

const MINT = "a5".repeat(32);
const body = (nav: unknown) => ({ vaults: [{ share_mint: MINT, nav_per_share: nav }] });
const HOUR = 60 * 60 * 1000;

let stored: Record<string, any>;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  stored = {};
  (globalThis as any).chrome = {
    storage: { local: { get: async () => ({ ...stored }), set: async (items: object) => void Object.assign(stored, items) } },
  };
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => body("1.01064000") }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as any).chrome;
});

describe("Prime share values", () => {
  it("reads each vault's value and skips what isn't a usable number", () => {
    expect(parseShareValues(body("1.01064000"))).toEqual({ [MINT]: 1.01064 });
    for (const bad of [null, "0", "-1", "NaN", "", 1.01]) expect(parseShareValues(body(bad))).toEqual({});
    for (const bad of [null, {}, { vaults: 5 }, { vaults: [null, { share_mint: "x", nav_per_share: "1" }] }]) {
      expect(parseShareValues(bad)).toEqual({});
    }
  });

  it("asks once, without cookies or account data, and reuses the answer", async () => {
    await Promise.all([getPrimeShareValues(), getPrimeShareValues()]);
    expect(await getPrimeShareValues()).toEqual({ [MINT]: 1.01064 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "https://app.arch.network/api/analytics/v1/vaults",
      { credentials: "omit", signal: expect.anything() },
    ]);
  });

  it("falls back to a recent value when Arch Prime can't be reached, but not to an old one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await getPrimeShareValues();
    fetchMock.mockRejectedValue(new Error("offline"));
    vi.setSystemTime(Date.now() + HOUR);
    expect(await getPrimeShareValues()).toEqual({ [MINT]: 1.01064 });
    vi.setSystemTime(Date.now() + 24 * HOUR);
    expect(await getPrimeShareValues()).toEqual({});
  });
});
