import { describe, it, expect } from "vitest";
import { describePortfolio, type HoldingsSnapshot } from "../portfolio-summary";
import type { PortfolioValuation } from "../prices";

const snapshot = (overrides: Partial<HoldingsSnapshot>): HoldingsSnapshot => ({
  network: "mainnet",
  btcSats: 150_000,
  btcPartial: false,
  archLamports: 0,
  tokenCount: 0,
  ...overrides,
});

const valuation = (overrides: Partial<PortfolioValuation>): PortfolioValuation => ({
  totalUsd: 90,
  btcPriced: true,
  unpricedTokens: 0,
  ...overrides,
});

describe("describePortfolio", () => {
  it("never values test assets in dollars", () => {
    const h = describePortfolio(snapshot({ network: "testnet4", archLamports: 42_000_000_001 }), valuation({}));
    expect(h.tone).toBe("test");
    expect(h.primary).toBe("42.000000001 ARCH");
    expect(h.secondary).toBe("Test assets · no monetary value");
    expect(h.primary).not.toContain("$");
  });

  it("reports unavailable instead of zero when nothing could be read", () => {
    const h = describePortfolio(snapshot({ btcSats: null, archLamports: null }), null);
    expect(h.tone).toBe("unavailable");
    expect(h.primary).not.toMatch(/0/);
  });

  it("says so when one side couldn't be read", () => {
    const h = describePortfolio(snapshot({ btcSats: null, archLamports: 5 }), valuation({}));
    expect(h.notes).toContain("Bitcoin balance couldn't be loaded");
  });

  it("flags partially read Bitcoin addresses", () => {
    const h = describePortfolio(snapshot({ btcPartial: true }), valuation({}));
    expect(h.secondary).toContain("Partial value");
    expect(h.notes).toContain("Some Bitcoin addresses couldn't be loaded");
  });

  it("shows an empty account as empty", () => {
    const h = describePortfolio(snapshot({ btcSats: 0 }), valuation({ totalUsd: 0 }));
    expect(h).toMatchObject({ tone: "empty", secondary: "No assets yet" });
  });

  it("names unpriced holdings rather than counting them as $0", () => {
    const h = describePortfolio(
      snapshot({ archLamports: 5_000_000_000, tokenCount: 2 }),
      valuation({ unpricedTokens: 1 }),
    );
    expect(h.secondary).toBe("+ $90.00 in other assets");
    expect(h.notes).toEqual(["Excludes 1 token with no price"]);
  });

  it("calls the total partial when only a token has no price", () => {
    const h = describePortfolio(
      snapshot({ tokenCount: 1 }),
      valuation({ unpricedTokens: 1 }),
    );
    expect(h.secondary).toBe("Partial value · $90.00");
  });

  it("groups the headline's digits and keeps every place", () => {
    const h = describePortfolio(snapshot({ archLamports: 1_234_567_000_000_001 }), valuation({}));
    expect(h.primary).toBe("1,234,567.000000001 ARCH");
  });

  it("keeps ARCH primary when BTC has no price", () => {
    const h = describePortfolio(snapshot({}), valuation({ btcPriced: false, totalUsd: 0 }));
    expect(h).toMatchObject({ primary: "0 ARCH", secondary: "USD price unavailable" });
  });

  it("marks stale prices", () => {
    const h = describePortfolio(snapshot({}), valuation({}), Date.now());
    expect(h.notes.some((n) => n.startsWith("Prices from"))).toBe(true);
  });

  it("presents a fully priced portfolio as its value, with no performance figure", () => {
    const h = describePortfolio(snapshot({}), valuation({}));
    expect(h).toEqual({ tone: "value", primary: "0 ARCH", secondary: "Portfolio value · $90.00", notes: [] });
  });

  it("doesn't call a wallet empty while its tokens are unknown", () => {
    const loading = describePortfolio(snapshot({ btcSats: 0, tokenCount: null }), valuation({ totalUsd: 0 }));
    expect(loading.tone).not.toBe("empty");
    expect(loading.secondary).not.toBe("Add Bitcoin to get started");

    const testnet = describePortfolio(
      snapshot({ network: "testnet4", btcSats: 0, tokenCount: null, tokensUnavailable: true }),
      null,
    );
    expect(testnet.secondary).not.toBe("Add Bitcoin to get started");
    expect(testnet.notes).toContain("Token balances couldn't be loaded");
  });

  it("marks a total that leaves out unreadable tokens as partial", () => {
    const h = describePortfolio(snapshot({ tokenCount: null, tokensUnavailable: true }), valuation({}));
    expect(h.secondary).toBe("Partial value · $90.00");
    expect(h.notes).toContain("Token balances couldn't be loaded");
  });

  it("shows ARCH as a balance only, with the dollars for everything else", () => {
    const only = describePortfolio(snapshot({ btcSats: 0, archLamports: 5_000_000_000 }), valuation({ totalUsd: 0 }));
    expect(only).toEqual({ tone: "value", primary: "5 ARCH", secondary: "No other assets", notes: [] });
    const mixed = describePortfolio(snapshot({ archLamports: 5_000_000_000 }), valuation({}));
    expect(mixed).toMatchObject({ primary: "5 ARCH", secondary: "+ $90.00 in other assets", notes: [] });
  });

  it("doesn't call prices unavailable while they load", () => {
    expect(describePortfolio(snapshot({}), null).secondary).toBe("Getting prices…");
  });
});
