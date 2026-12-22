import {
  LIQ_DISTANCE_CRITICAL_PCT,
  LIQ_DISTANCE_WARNING_PCT,
  MARGIN_CRITICAL_PCT,
  MARGIN_WARNING_PCT,
  type PrimeBadgeState,
  type PrimeHealthStatus,
  type PrimePerpsAccount,
} from "./types";

export interface RawMarginInputs {
  maintenance_margin: number;
  free_collateral: number;
  initial_margin: number;
  maintenance_backing?: number | null;
  cross_cash?: number | null;
}

/**
 * Compute account margin ratio percentage matching Arch Prime perps math.
 * Returns null when maintenance margin is required but coverage is <= 0.
 */
export function computeMarginRatioPct(raw: RawMarginInputs): number | null {
  const maint = Math.max(0, Number(raw.maintenance_margin) || 0);
  const free = Number(raw.free_collateral) || 0;
  const init = Math.max(0, Number(raw.initial_margin) || 0);
  const backing =
    raw.maintenance_backing != null && Number.isFinite(Number(raw.maintenance_backing))
      ? Number(raw.maintenance_backing)
      : free + init;
  const crossCash =
    raw.cross_cash != null && Number.isFinite(Number(raw.cross_cash))
      ? Number(raw.cross_cash)
      : 0;
  const debt = crossCash < 0 ? -crossCash : 0;
  const required = maint + debt;
  if (required <= 0) return 0;
  const coverage = backing + debt;
  if (coverage <= 0) return null;
  return Math.ceil((required * 10_000) / coverage) / 100;
}

/**
 * Percentage distance from mark price to liquidation price, clamped to >= 0.
 * Returns null when liquidation price or mark price is unavailable.
 */
export function computeLiquidationDistancePct(
  markPrice: number,
  liquidationPrice: number | null,
  side: "long" | "short",
): number | null {
  if (liquidationPrice === null || !Number.isFinite(liquidationPrice) || liquidationPrice <= 0) {
    return null;
  }
  if (!Number.isFinite(markPrice) || markPrice <= 0) {
    return null;
  }
  const delta = side === "long" ? markPrice - liquidationPrice : liquidationPrice - markPrice;
  const pct = (delta / markPrice) * 100;
  return Math.max(0, Math.round(pct * 100) / 100);
}

export interface PrimeHealthEvaluation {
  health: PrimeHealthStatus;
  badge: PrimeBadgeState;
  nearestLiqDistancePct: number | null;
}

/**
 * Classify margin health and badge alert severity from an open perps account.
 * Flat accounts (no open positions) always evaluate as healthy with no badge.
 */
export function evaluatePrimeHealth(account: PrimePerpsAccount | null): PrimeHealthEvaluation {
  if (!account || account.positions.length === 0) {
    return { health: "healthy", badge: "none", nearestLiqDistancePct: null };
  }

  let nearestLiq: number | null = null;
  for (const pos of account.positions) {
    if (pos.liquidationDistancePct !== null) {
      nearestLiq =
        nearestLiq === null
          ? pos.liquidationDistancePct
          : Math.min(nearestLiq, pos.liquidationDistancePct);
    }
  }

  const ratio = account.marginRatioPct;
  const uncoveredMaint = ratio === null && account.maintenanceMargin > 0;

  if (
    uncoveredMaint ||
    (ratio !== null && ratio >= MARGIN_CRITICAL_PCT) ||
    (nearestLiq !== null && nearestLiq <= LIQ_DISTANCE_CRITICAL_PCT)
  ) {
    return { health: "critical", badge: "critical", nearestLiqDistancePct: nearestLiq };
  }

  if (
    (ratio !== null && ratio >= MARGIN_WARNING_PCT) ||
    (nearestLiq !== null && nearestLiq <= LIQ_DISTANCE_WARNING_PCT)
  ) {
    return { health: "warning", badge: "warning", nearestLiqDistancePct: nearestLiq };
  }

  return { health: "healthy", badge: "none", nearestLiqDistancePct: nearestLiq };
}
