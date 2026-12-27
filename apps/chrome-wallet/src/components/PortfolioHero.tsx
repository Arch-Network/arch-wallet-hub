/** Lead with native ARCH. The secondary line distinguishes the priced
 * portfolio from the native balance and never values testnet assets. */
import { useEffect, useState } from "react";
import { valuatePortfolio, type PortfolioValuation } from "../utils/prices";
import { describePortfolio, type HoldingsSnapshot } from "../utils/portfolio-summary";
import RollingNumber from "./motion/RollingNumber";

interface PortfolioHeroProps {
  snapshot: HoldingsSnapshot;
  tokens: { mint: string; balance: number; decimals: number }[];
  hidden: boolean;
  onToggle: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}

export default function PortfolioHero({ snapshot, tokens, hidden, onToggle, refreshing, onRefresh }: PortfolioHeroProps) {
  const [valuation, setValuation] = useState<PortfolioValuation | null>(null);
  const { network, btcSats, archLamports } = snapshot;

  useEffect(() => {
    if (network !== "mainnet") {
      setValuation(null);
      return;
    }
    let cancelled = false;
    valuatePortfolio({
      btcSats: btcSats ?? 0,
      archLamports: archLamports ?? 0,
      tokens: tokens.map((t) => ({ mint: t.mint, rawAmount: t.balance, decimals: t.decimals })),
      network,
    }).then(
      (v) => !cancelled && setValuation(v),
      () => !cancelled && setValuation(null),
    );
    return () => {
      cancelled = true;
    };
  }, [btcSats, archLamports, tokens, network]);

  const headline = describePortfolio(snapshot, valuation);
  const hasAmount = headline.primary.endsWith(" ARCH");
  const amount = hasAmount ? headline.primary.slice(0, -5) : headline.primary;

  return (
    <div className="balance-hero" data-tone={headline.tone} data-length={amount.length > 14 ? "xl" : amount.length > 9 ? "l" : undefined}>
      <svg className="balance-art" viewBox="0 0 236 152" fill="none" aria-hidden="true">
        {Array.from({ length: 26 }, (_, i) => (
          <path key={i} stroke="currentColor" strokeWidth="1.1"
            d={`M ${-5 + i * 5} 165 L ${99 + i * 2} ${20 + i * 4}
                q 13 -19 26 0 L ${248 - i * 2} 165`} />
        ))}
      </svg>
      <div className="balance-tools">
        <span>Arch balance</span>
        <button onClick={onToggle} aria-label={hidden ? "Show balances" : "Hide balances"} aria-pressed={hidden}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {hidden && <path d="M3 3l18 18" />}
          </svg>
        </button>
        <button onClick={onRefresh} disabled={refreshing} title="Refresh balances" aria-label="Refresh balances">
          <span className={refreshing ? "refresh-icon spinning" : "refresh-icon"}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-3.6-7.2" />
              <polyline points="21 4 21 10 15 10" />
            </svg>
          </span>
        </button>
      </div>
      <div className="balance-amount" title={hidden ? undefined : headline.primary}>
        {hidden ? "••••••" : <><RollingNumber value={amount} ariaLabel={headline.primary} />{hasAmount && <span className="balance-unit" aria-hidden="true"> ARCH</span>}</>}
      </div>
      <div className="balance-label">{hidden && headline.secondary.includes("$") ? "Portfolio value hidden" : headline.secondary}</div>
      {headline.notes.length > 0 && (
        <ul className="balance-notes">
          {headline.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {headline.tone === "unavailable" && (
        <button className="btn btn-secondary btn-sm balance-retry" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Retrying…" : "Retry"}
        </button>
      )}
    </div>
  );
}
