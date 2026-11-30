import { U64_MAX } from "./u64-amount";

const SATS_PER_BTC = 100_000_000;

function trimDecimalZeros(value: string): string {
  return value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/**
 * Convert a fiat amount to a BTC input rounded to whole satoshis.
 * The wallet still submits BTC; USD is only an input convenience.
 */
export function usdInputToBtc(input: string, btcUsd: number | null): string {
  if (!input.trim() || btcUsd === null || !Number.isFinite(btcUsd) || btcUsd <= 0) {
    return "";
  }
  const usd = Number(input);
  if (!Number.isFinite(usd) || usd < 0) return "";
  const sats = Math.round((usd / btcUsd) * SATS_PER_BTC);
  return trimDecimalZeros((sats / SATS_PER_BTC).toFixed(8));
}

/** Convert a BTC input to a plain numeric USD input value. */
export function btcInputToUsd(input: string, btcUsd: number | null): string {
  if (!input.trim() || btcUsd === null || !Number.isFinite(btcUsd) || btcUsd <= 0) {
    return "";
  }
  const btc = Number(input);
  if (!Number.isFinite(btc) || btc < 0) return "";
  const usd = btc * btcUsd;
  return usd.toFixed(usd > 0 && usd < 1 ? 4 : 2);
}

/**
 * Format an atomic token balance as an exact, input-safe decimal.
 * Unlike locale display strings, the result never contains commas.
 */
export function rawTokenAmountToInput(rawAmount: string, decimals: number): string {
  const normalized = rawAmount.trim();
  if (!/^\d+$/.test(normalized)) return "";

  const digits = BigInt(normalized).toString();
  if (decimals <= 0) return digits;

  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const BTC_DECIMALS = 8;
export const ARCH_DECIMALS = 9;

/**
 * Exact decimal-string to atomic-unit parser (sats, lamports, raw token
 * units). Never goes through a float, so the review screen and the
 * signed amount always agree. Input with more decimal places than the
 * asset supports is rejected rather than rounded.
 */
export function parseTokenDisplayAmountToRaw(input: string, decimals: number): bigint {
  const normalized = input.trim();
  const match = /^(\d*)(?:\.(\d+))?$/.exec(normalized);
  if (!normalized || !match || (!match[1] && !match[2])) {
    throw new Error("Enter a valid amount");
  }

  const wholePart = match[1] ?? "";
  const fractionalPart = match[2] ?? "";
  if (fractionalPart.length > decimals) {
    throw new Error(`Amount supports up to ${decimals} decimal places`);
  }

  const scale = 10n ** BigInt(decimals);
  const whole = BigInt(wholePart || "0") * scale;
  const fractional = decimals > 0 ? BigInt(fractionalPart.padEnd(decimals, "0") || "0") : 0n;
  const raw = whole + fractional;
  if (raw <= 0n) throw new Error("Amount must be greater than zero");
  return raw;
}

export function tryParseTokenDisplayAmountToRaw(input: string, decimals: number): bigint | null {
  try {
    return parseTokenDisplayAmountToRaw(input, decimals);
  } catch {
    return null;
  }
}

/** BTC amount input to sats. Throws on invalid input or more than 8 decimals. */
export function parseBtcAmountToSats(input: string): number {
  const sats = parseTokenDisplayAmountToRaw(input, BTC_DECIMALS);
  // 21M BTC fits comfortably in a double; anything above is nonsense.
  if (sats > 21_000_000n * 100_000_000n) throw new Error("Amount exceeds the BTC supply");
  return Number(sats);
}

export function tryParseBtcAmountToSats(input: string): number | null {
  try {
    return parseBtcAmountToSats(input);
  } catch {
    return null;
  }
}

/** ARCH amount input to lamports (u64). Throws on invalid input or more than 9 decimals. */
export function parseArchAmountToLamports(input: string): bigint {
  const lamports = parseTokenDisplayAmountToRaw(input, ARCH_DECIMALS);
  if (lamports > U64_MAX) throw new Error("Amount is too large");
  return lamports;
}

export function tryParseArchAmountToLamports(input: string): bigint | null {
  try {
    return parseArchAmountToLamports(input);
  } catch {
    return null;
  }
}
