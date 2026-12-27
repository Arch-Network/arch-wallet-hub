import { formatAmountText, formatSwapAmount } from "../../../utils/format";

/** `balance` is null when it isn't known, which must not read as zero. */
export function swapBalanceLabel(
  balance: number | null,
  symbol: string,
  decimals: number,
  failed: boolean,
): string {
  if (balance !== null) return `Bal ${formatAmountText(formatSwapAmount(balance, decimals), decimals)} ${symbol}`;
  return failed ? "Balance unavailable" : "Loading balance…";
}
