import { formatSwapBalance } from "../../../utils/format";

/** `balance` is null when it isn't known, which must not read as zero. */
export function swapBalanceLabel(
  balance: number | null,
  symbol: string,
  decimals: number,
  failed: boolean,
): string {
  if (balance !== null) return `Bal ${formatSwapBalance(balance, symbol, decimals)}`;
  return failed ? "Balance unavailable" : "Loading balance…";
}
