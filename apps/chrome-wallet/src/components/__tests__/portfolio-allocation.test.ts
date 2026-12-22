import { describe, expect, it } from "vitest";
import { computeAllocationSegments, formatAllocationSummary } from "../PortfolioHero";
import type { PortfolioValuation } from "../../utils/prices";

function makeValuation(overrides: Partial<PortfolioValuation>): PortfolioValuation {
  return {
    btcUsd: 0,
    archUsd: 0,
    tokenUsd: 0,
    totalUsd: 0,
    btcPriced: true,
    archPriced: true,
    pricedAt: 1_700_000_000_000,
    stale: false,
    tokenBreakdown: {},
    ...overrides,
  };
}

describe("PortfolioHero allocation hairline", () => {
  it("returns empty segments when valuation is missing or zero", () => {
    expect(computeAllocationSegments(null)).toEqual([]);
    expect(computeAllocationSegments(makeValuation({ totalUsd: 0 }))).toEqual([]);
  });

  it("computes normalized percentages for BTC, ARCH, and APL", () => {
    const segments = computeAllocationSegments(
      makeValuation({ btcUsd: 15_000, archUsd: 2_500, tokenUsd: 7_500, totalUsd: 25_000 }),
    );
    expect(segments.map((s) => s.id)).toEqual(["btc", "arch", "apl"]);
    expect(segments[0]!.percent).toBeCloseTo(60, 5);
    expect(segments[1]!.percent).toBeCloseTo(10, 5);
    expect(segments[2]!.percent).toBeCloseTo(30, 5);
  });

  it("omits zero-valued asset buckets and formats tooltip summary without em dashes", () => {
    const segments = computeAllocationSegments(
      makeValuation({ btcUsd: 14_910, archUsd: 0, tokenUsd: 8_000, totalUsd: 22_910 }),
    );
    expect(segments.map((s) => s.id)).toEqual(["btc", "apl"]);
    const summary = formatAllocationSummary(segments);
    expect(summary).toContain("BTC 65.1%");
    expect(summary).toContain("APL 34.9%");
    expect(summary).not.toContain("\u2014");
  });
});
