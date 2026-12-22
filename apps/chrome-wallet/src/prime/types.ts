import type { NetworkId } from "../state/types";

export const ARCH_PRIME_APP_URL = "https://app.arch.network";
export const ARCH_PRIME_API_BASE_URL = "https://app.arch.network";

export const PRIME_GET_PORTFOLIO_MESSAGE = "PRIME_GET_PORTFOLIO";
export const PRIME_REFRESH_BADGE_MESSAGE = "PRIME_REFRESH_BADGE";
export const PRIME_BADGE_ALERTS_KEY = "arch_wallet_prime_badge_alerts";
export const PRIME_BADGE_ALARM = "arch-wallet-prime-health";

export const MARGIN_WARNING_PCT = 60;
export const MARGIN_CRITICAL_PCT = 80;
export const LIQ_DISTANCE_WARNING_PCT = 10;
export const LIQ_DISTANCE_CRITICAL_PCT = 5;

export type PrimeHealthStatus = "healthy" | "warning" | "critical";
export type PrimeBadgeState = "none" | "warning" | "critical";

export interface PrimePosition {
  market: number;
  symbol: string;
  side: "long" | "short";
  marginMode: "cross" | "isolated";
  size: number;
  sizeUnit: string;
  entryPrice: number;
  markPrice: number;
  unrealizedPnl: number;
  margin: number;
  leverage: number | null;
  liquidationPrice: number | null;
  liquidationDistancePct: number | null;
}

export interface PrimeBridgeItem {
  id: string;
  kind: "deposit" | "withdrawal";
  amountSats: number | null;
  state: string;
  pending: boolean;
  confirmations: number | null;
  destination: string | null;
  observedAt: string | null;
  txid: string | null;
}

export interface PrimeBridgeReadiness {
  ready: boolean;
  depositsPaused: boolean;
  withdrawalsPaused: boolean;
  lowLiquidity: boolean;
  holds: string[];
}

export interface PrimePerpsAccount {
  equity: number;
  freeCollateral: number;
  withdrawable: number;
  initialMargin: number;
  maintenanceMargin: number;
  isolatedMargin: number;
  unrealizedPnl: number;
  marginRatioPct: number | null;
  openOrdersCount: number;
  positions: PrimePosition[];
}

export interface PrimePortfolioSnapshot {
  status: "ok" | "testnet" | "empty" | "error";
  network: NetworkId;
  fetchedAt: number;
  account: PrimePerpsAccount | null;
  bridgeHistory: PrimeBridgeItem[];
  pendingBridgeCount: number;
  bridgeReadiness: PrimeBridgeReadiness | null;
  health: PrimeHealthStatus;
  nearestLiqDistancePct: number | null;
  error?: string;
  errorCode?: string;
}

export interface PrimePortfolioResponse {
  ok: boolean;
  data?: PrimePortfolioSnapshot;
  error?: string;
}
