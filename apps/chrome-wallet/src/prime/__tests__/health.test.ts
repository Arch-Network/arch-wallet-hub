import { describe, expect, it } from "vitest";
import {
  computeLiquidationDistancePct,
  computeMarginRatioPct,
  evaluatePrimeHealth,
} from "../health";
import type { PrimePerpsAccount, PrimePosition } from "../types";

function makePosition(overrides: Partial<PrimePosition> = {}): PrimePosition {
  return {
    market: 0,
    symbol: "BTC-PERP",
    side: "long",
    marginMode: "cross",
    size: 0.15,
    sizeUnit: "BTC",
    entryPrice: 44_000,
    markPrice: 45_000,
    unrealizedPnl: 150,
    margin: 0,
    leverage: 5,
    liquidationPrice: 30_000,
    liquidationDistancePct: 33.33,
    ...overrides,
  };
}

function makeAccount(overrides: Partial<PrimePerpsAccount> = {}): PrimePerpsAccount {
  return {
    equity: 10_000,
    freeCollateral: 7_000,
    withdrawable: 6_500,
    initialMargin: 3_000,
    maintenanceMargin: 1_500,
    isolatedMargin: 0,
    unrealizedPnl: 150,
    marginRatioPct: 15,
    openOrdersCount: 0,
    positions: [makePosition()],
    ...overrides,
  };
}

describe("computeMarginRatioPct", () => {
  it("returns 0 when no maintenance margin or debt is required", () => {
    expect(
      computeMarginRatioPct({
        maintenance_margin: 0,
        free_collateral: 1_000_000,
        initial_margin: 0,
      }),
    ).toBe(0);
  });

  it("computes ratio using maintenance_backing when provided", () => {
    // 150 / 1000 = 15%
    expect(
      computeMarginRatioPct({
        maintenance_margin: 150_000_000,
        free_collateral: 500_000_000,
        initial_margin: 300_000_000,
        maintenance_backing: 1_000_000_000,
        cross_cash: 0,
      }),
    ).toBe(15);
  });

  it("falls back to free_collateral + initial_margin and folds negative cross_cash debt", () => {
    // backing = 400 + 200 = 600; debt = 100; required = 300 + 100 = 400; coverage = 700 -> ceil(400*10000/700)/100 = 57.15
    expect(
      computeMarginRatioPct({
        maintenance_margin: 300,
        free_collateral: 400,
        initial_margin: 200,
        cross_cash: -100,
      }),
    ).toBe(57.15);
  });

  it("returns null when maintenance is required but coverage is <= 0", () => {
    expect(
      computeMarginRatioPct({
        maintenance_margin: 500,
        free_collateral: -100,
        initial_margin: 0,
        maintenance_backing: 0,
      }),
    ).toBeNull();
  });
});

describe("computeLiquidationDistancePct", () => {
  it("computes long and short distances accurately", () => {
    expect(computeLiquidationDistancePct(50_000, 45_000, "long")).toBe(10);
    expect(computeLiquidationDistancePct(100, 104, "short")).toBe(4);
  });

  it("clamps crossed liquidation prices to 0 and returns null when missing", () => {
    expect(computeLiquidationDistancePct(40_000, 42_000, "long")).toBe(0);
    expect(computeLiquidationDistancePct(40_000, null, "long")).toBeNull();
    expect(computeLiquidationDistancePct(0, 35_000, "long")).toBeNull();
  });
});

describe("evaluatePrimeHealth", () => {
  it("returns healthy/none for null or flat accounts", () => {
    expect(evaluatePrimeHealth(null)).toEqual({
      health: "healthy",
      badge: "none",
      nearestLiqDistancePct: null,
    });
    expect(evaluatePrimeHealth(makeAccount({ positions: [], marginRatioPct: 95 }))).toEqual({
      health: "healthy",
      badge: "none",
      nearestLiqDistancePct: null,
    });
  });

  it("returns healthy below warning thresholds", () => {
    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: 59.9,
          positions: [makePosition({ liquidationDistancePct: 10.1 })],
        }),
      ),
    ).toEqual({
      health: "healthy",
      badge: "none",
      nearestLiqDistancePct: 10.1,
    });
  });

  it("triggers warning at >= 60% margin ratio or <= 10% liquidation distance", () => {
    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: 60,
          positions: [makePosition({ liquidationDistancePct: 25 })],
        }),
      ).badge,
    ).toBe("warning");

    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: 20,
          positions: [makePosition({ liquidationDistancePct: 10 })],
        }),
      ).badge,
    ).toBe("warning");
  });

  it("triggers critical at >= 80% margin ratio, <= 5% liq distance, or uncovered maintenance", () => {
    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: 80,
          positions: [makePosition({ liquidationDistancePct: 20 })],
        }),
      ),
    ).toEqual({
      health: "critical",
      badge: "critical",
      nearestLiqDistancePct: 20,
    });

    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: 40,
          positions: [makePosition({ liquidationDistancePct: 5 })],
        }),
      ).badge,
    ).toBe("critical");

    expect(
      evaluatePrimeHealth(
        makeAccount({
          marginRatioPct: null,
          maintenanceMargin: 500,
          positions: [makePosition({ liquidationDistancePct: null })],
        }),
      ).badge,
    ).toBe("critical");
  });
});
