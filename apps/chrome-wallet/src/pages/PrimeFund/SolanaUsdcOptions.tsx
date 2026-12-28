import type { AusdRoute } from "../../prime/funding-types";
import { formatBaseUnits } from "../../utils/amount-display";

type Props = { route: AusdRoute; enabled: boolean };

/** Before sign-in only. No account data or deposit address goes into an external quote. */
export default function SolanaUsdcOptions({ route, enabled }: Props) {
  if (!enabled || route.routeId !== 19 || route.sourceNetwork !== "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" ||
      route.decimals !== 6 || !/^[1-9]\d*$/.test(route.minimumDeposit)) return null;

  const minimum = formatBaseUnits(BigInt(route.minimumDeposit), route.decimals);
  return (
    <details className="prime-fund-options">
      <summary>Need USDC on Solana?</summary>
      <p className="prime-fund-note">
        Get native USDC in your own Solana wallet first. Bitpont opens in a new tab and may earn a fee.
        Check the receiving wallet, fees and minimum output. Keep SOL for gas. Return here to deposit at
        least {minimum} USDC separately.
      </p>
      <a href="https://www.bitpont.com/swap/sol/usdc/#swap-workspace" target="_blank" rel="noopener noreferrer">
        Swap SOL for USDC on Solana ↗
      </a>
      <a href="https://www.bitpont.com/bridge/polygon/usdc/solana/usdc/#bridgeTicket" target="_blank" rel="noopener noreferrer">
        Bridge Polygon USDC to Solana ↗
      </a>
    </details>
  );
}
