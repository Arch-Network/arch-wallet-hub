/**
 * Receive-side amount card. Read-only display of the quoted buy
 * amount, the matching USD value, and a refreshing-shimmer when the
 * engine is fetching a new quote.
 */
import { formatSwapAmount } from "../../../utils/format";
import RollingNumber from "../../../components/motion/RollingNumber";
import { swapBalanceLabel } from "./balance-label";
import { TokenChip } from "./TokenChip";

type Props = {
  amount: number;
  symbol: string;
  /** Decimal places to show for this token. */
  decimals: number;
  iconPath?: string;
  usdValue: number;
  showUsd: boolean;
  isRefreshing: boolean;
  walletConnected: boolean;
  /** Display units; null when unknown. */
  balance: number | null;
  balanceFailed: boolean;
  /** View-transition slot identity toggled when flipping sell/buy cards. */
  swapSlot?: "a" | "b";
  onPickToken?: () => void;
};

function formatUsd(usd: number): string | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

export function ReceiveAmountCard({
  amount,
  symbol,
  decimals,
  iconPath,
  usdValue,
  showUsd,
  isRefreshing,
  walletConnected,
  balance,
  balanceFailed,
  swapSlot,
  onPickToken,
}: Props) {
  const usdLabel = showUsd ? formatUsd(usdValue) : null;
  const formattedAmount = formatSwapAmount(amount, decimals);
  return (
    <div className="swap-card swap-card-receive" data-swap-slot={swapSlot}>
      <div className="swap-card-header">
        <span className="swap-card-label">You receive</span>
        {walletConnected && (
          <span className="swap-card-balance">
            {swapBalanceLabel(balance, symbol, decimals, balanceFailed)}
          </span>
        )}
      </div>
      <div className="swap-card-row">
        <span
          className={`swap-card-output ${
            isRefreshing ? "swap-card-output-refreshing" : ""
          }`}
        >
          <RollingNumber value={formattedAmount} />
        </span>
        <TokenChip symbol={symbol} iconPath={iconPath} onClick={onPickToken} />
      </div>
      <div className="swap-card-sub">{usdLabel ?? "\u00a0"}</div>
    </div>
  );
}
