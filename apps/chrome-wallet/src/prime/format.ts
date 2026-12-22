import type { PrimeHealthStatus } from "./types";

export function formatPrimeUsd(value: number): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return value < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatPrimeSignedUsd(value: number): string {
  if (Math.abs(value) < 0.005) return "$0.00";
  const prefix = value > 0 ? "+" : "-";
  const formatted = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${prefix}$${formatted}`;
}

export function formatPrimePrice(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  const abs = Math.abs(value);
  const decimals = abs >= 1_000 ? 0 : abs >= 1 ? 2 : 4;
  return `$${abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatPrimeSize(size: number, unit: string): string {
  const abs = Math.abs(size);
  const maxDigits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4;
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDigits,
  });
  return `${formatted} ${unit}`;
}

export function formatPrimeSats(sats: number | null): string {
  if (sats === null || !Number.isFinite(sats)) return "BTC";
  return `${(sats / 1e8).toFixed(8)} BTC`;
}

export function formatMarginRatio(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "100%+";
  return `${pct.toFixed(1)}%`;
}

export function healthLabel(health: PrimeHealthStatus): string {
  if (health === "critical") return "At Risk";
  if (health === "warning") return "Watch";
  return "Healthy";
}

export function healthToneClass(health: PrimeHealthStatus): "safe" | "warn" | "danger" {
  if (health === "critical") return "danger";
  if (health === "warning") return "warn";
  return "safe";
}

export function formatBridgeStateLabel(state: string): string {
  const normalized = state.toLowerCase();
  if (normalized === "claimed" || normalized === "completed") return "Settled";
  if (normalized === "confirming" || normalized === "confirmed" || normalized === "observed") {
    return "Confirming";
  }
  if (normalized === "pending" || normalized === "broadcast") return "Pending";
  return state.charAt(0).toUpperCase() + state.slice(1);
}
