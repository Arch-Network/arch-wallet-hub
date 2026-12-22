import { describe, expect, it, vi } from "vitest";
import { refreshPrimeBadge, type BadgeActionApi } from "../badge";
import type { PrimePortfolioSnapshot } from "../types";

function makeAction() {
  const calls: { text?: string; bg?: string; fg?: string }[] = [];
  const action: BadgeActionApi = {
    setBadgeText: vi.fn(({ text }) => {
      calls.push({ text: text ?? "" });
    }),
    setBadgeBackgroundColor: vi.fn(({ color }) => {
      calls.push({ bg: String(color) });
    }),
    setBadgeTextColor: vi.fn(({ color }) => {
      calls.push({ fg: String(color) });
    }),
  };
  return { action, calls };
}

const MAINNET_STATE = {
  network: "mainnet" as const,
  activeAccountId: "acct-1",
  accounts: [
    {
      id: "acct-1",
      label: "Main",
      btcAddress: "bc1p...",
      publicKeyHex: "02" + "a".repeat(64),
      archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
      kind: "turnkey" as const,
      turnkeyResourceId: "r",
      organizationId: "o",
      authMethod: "passkey" as const,
      createdAt: 0,
    },
  ],
};

function makeSnapshot(marginRatioPct: number, liqDist = 20): PrimePortfolioSnapshot {
  return {
    status: "ok",
    network: "mainnet",
    fetchedAt: 1,
    account: {
      equity: 5_000,
      freeCollateral: 1_000,
      withdrawable: 0,
      initialMargin: 4_000,
      maintenanceMargin: 3_000,
      isolatedMargin: 0,
      unrealizedPnl: -500,
      marginRatioPct,
      openOrdersCount: 0,
      positions: [
        {
          market: 0,
          symbol: "BTC-PERP",
          side: "long",
          marginMode: "cross",
          size: 0.2,
          sizeUnit: "BTC",
          entryPrice: 45_000,
          markPrice: 44_000,
          unrealizedPnl: -500,
          margin: 0,
          leverage: 10,
          liquidationPrice: 35_000,
          liquidationDistancePct: liqDist,
        },
      ],
    },
    bridgeHistory: [],
    pendingBridgeCount: 0,
    bridgeReadiness: null,
    health: marginRatioPct >= 80 ? "critical" : marginRatioPct >= 60 ? "warning" : "healthy",
    nearestLiqDistancePct: liqDist,
  };
}

describe("refreshPrimeBadge", () => {
  it("clears immediately when locked without calling the API client", async () => {
    const { action } = makeAction();
    const getPortfolio = vi.fn();

    const badge = await refreshPrimeBadge({
      isUnlocked: async () => false,
      isAlertsEnabled: async () => true,
      getState: async () => MAINNET_STATE,
      client: { getPortfolio },
      action,
    });

    expect(badge).toBe("none");
    expect(getPortfolio).not.toHaveBeenCalled();
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "" });
  });

  it("clears immediately when user disabled alerts in Settings", async () => {
    const { action } = makeAction();
    const getPortfolio = vi.fn();

    const badge = await refreshPrimeBadge({
      isUnlocked: async () => true,
      isAlertsEnabled: async () => false,
      getState: async () => MAINNET_STATE,
      client: { getPortfolio },
      action,
    });

    expect(badge).toBe("none");
    expect(getPortfolio).not.toHaveBeenCalled();
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "" });
  });

  it("clears on testnet without polling", async () => {
    const { action } = makeAction();
    const getPortfolio = vi.fn();

    const badge = await refreshPrimeBadge({
      isUnlocked: async () => true,
      isAlertsEnabled: async () => true,
      getState: async () => ({ ...MAINNET_STATE, network: "testnet4" }),
      client: { getPortfolio },
      action,
    });

    expect(badge).toBe("none");
    expect(getPortfolio).not.toHaveBeenCalled();
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "" });
  });

  it("sets amber warning badge at >= 60% margin ratio", async () => {
    const { action } = makeAction();
    const badge = await refreshPrimeBadge({
      isUnlocked: async () => true,
      isAlertsEnabled: async () => true,
      getState: async () => MAINNET_STATE,
      client: { getPortfolio: async () => makeSnapshot(65, 18) },
      action,
    });

    expect(badge).toBe("warning");
    expect(action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: "#d97706" });
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "!" });
  });

  it("sets red critical badge at >= 80% margin ratio or <= 5% liq distance", async () => {
    const { action } = makeAction();
    const badge = await refreshPrimeBadge({
      isUnlocked: async () => true,
      isAlertsEnabled: async () => true,
      getState: async () => MAINNET_STATE,
      client: { getPortfolio: async () => makeSnapshot(84.2, 2.6) },
      action,
    });

    expect(badge).toBe("critical");
    expect(action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: "#dc2626" });
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "!" });
  });

  it("clears badge when healthy", async () => {
    const { action } = makeAction();
    const badge = await refreshPrimeBadge({
      isUnlocked: async () => true,
      isAlertsEnabled: async () => true,
      getState: async () => MAINNET_STATE,
      client: { getPortfolio: async () => makeSnapshot(18.4, 30) },
      action,
    });

    expect(badge).toBe("none");
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "" });
  });
});
