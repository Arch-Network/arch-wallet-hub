import { useEffect, useState } from "react";
import { funding } from "../../prime/funding-client";
import type { AusdRoute } from "../../prime/funding-types";
import { formatBaseUnits } from "../../utils/amount-display";
import { useBridgeStatus } from "./useBridgeStatus";

type Props = { route: AusdRoute; enabled: boolean };

/** Before sign-in only. No account data or deposit address goes into an external quote. */
export default function SolanaUsdcOptions({ route, enabled }: Props) {
  if (!enabled || route.routeId !== 19 || route.sourceNetwork !== "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" ||
      route.decimals !== 6 || !/^[1-9]\d*$/.test(route.minimumDeposit) || !route.destinations.length) return null;

  return <FundingDisclosure route={route} />;
}

function FundingDisclosure({ route }: { route: AusdRoute }) {
  const [open, setOpen] = useState(false);

  // An external quote can outlive the deposit terms. Recheck only when the user expands again.
  useEffect(() => {
    if (!open) return;
    const closeIfHidden = () => {
      if (document.visibilityState === "hidden") setOpen(false);
    };
    closeIfHidden();
    document.addEventListener("visibilitychange", closeIfHidden);
    return () => document.removeEventListener("visibilitychange", closeIfHidden);
  }, [open]);

  return (
    <details className="prime-fund-options" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Need USDC on Solana?</summary>
      {open && <CheckedOptions route={route} />}
    </details>
  );
}

/** Recheck on each expansion. The network picker may have been open since before a pause or minimum change. */
function CheckedOptions({ route }: { route: AusdRoute }) {
  const { status, error } = useBridgeStatus(funding.ausdStatus);
  if (error) return <p role="status">Couldn't verify deposits. Close and reopen these options to retry.</p>;
  if (!status) return <p role="status">Checking Solana deposits…</p>;
  if (status.depositsPaused !== false) return <p role="status">Deposits are paused. Check again later.</p>;

  const current = status.routes.find((item) => item.routeId === route.routeId);
  if (
    !current ||
    current.sourceNetwork !== route.sourceNetwork ||
    current.decimals !== route.decimals ||
    current.minimumDeposit !== route.minimumDeposit ||
    !route.destinations.every((destination) => current.destinations.includes(destination))
  ) {
    return <p role="status">Deposit terms changed. Reopen the aUSD deposit screen before funding.</p>;
  }

  const minimum = formatBaseUnits(BigInt(current.minimumDeposit), current.decimals);
  return (
    <>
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
      <a href="https://www.bitpont.com/bridge/arbitrum/usdc/solana/usdc/#bridgeTicket" target="_blank" rel="noopener noreferrer">
        Bridge Arbitrum USDC to Solana ↗
      </a>
      <a href="https://www.bitpont.com/bridge/evm-56/usdc/solana/usdc/#bridgeTicket" target="_blank" rel="noopener noreferrer">
        Bridge Binance-Peg USDC on BNB Smart Chain to Solana ↗
      </a>
    </>
  );
}
