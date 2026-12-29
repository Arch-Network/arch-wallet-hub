/** Lead with native ARCH. The secondary line distinguishes the priced
 * portfolio from the native balance and never values testnet assets. */
import { valuatePortfolio } from "../utils/prices";
import type { UsdPricesState } from "../hooks/useUsdPrices";
import { describePortfolio, type HoldingsSnapshot } from "../utils/portfolio-summary";
import RollingNumber from "./motion/RollingNumber";

interface PortfolioHeroProps {
  snapshot: HoldingsSnapshot;
  tokens: { mint: string; balance: number; decimals: number }[];
  prices: UsdPricesState;
  hidden: boolean;
  onToggle: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}

// Keep the contours static while the balance and refresh state change.
const balanceArt = (
  <svg className="balance-art" viewBox="0 0 220 120" preserveAspectRatio="none" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="arch-ridge" x1="0" y1="1" x2="0.8" y2="0">
        <stop stopColor="#ff5e00" stopOpacity="0" />
        <stop offset=".48" stopColor="#ff5e00" />
        <stop offset=".75" stopColor="#ffaf68" />
        <stop offset="1" stopColor="#ff5e00" />
      </linearGradient>
    </defs>
    <g stroke="url(#arch-ridge)" strokeWidth="1.25">
      {Array.from({ length: 36 }, (_, i) => (
        <path
          key={i}
          d={`M 0 ${100 + i} C 82 ${105 + i * 2} ${88 + i} ${15 + i * 2} ${134 + i} ${15 + i * 2}
              S 184 ${104 - i * 2} 240 ${84 - i * 2}`}
        />
      ))}
    </g>
  </svg>
);

export default function PortfolioHero({ snapshot, tokens, prices, hidden, onToggle, refreshing, onRefresh }: PortfolioHeroProps) {
  const valuation = prices.loading
    ? null
    : valuatePortfolio(
        {
          btcSats: snapshot.btcSats ?? 0,
          tokens: tokens.map((t) => ({ mint: t.mint, rawAmount: t.balance, decimals: t.decimals })),
          network: snapshot.network,
        },
        prices,
      );
  const headline = describePortfolio(snapshot, valuation, prices.staleSince);
  const hasAmount = headline.primary.endsWith(" ARCH");
  const amount = hasAmount ? headline.primary.slice(0, -5) : headline.primary;

  const length = amount.length > 14 ? "xl" : amount.length > 9 ? "l" : undefined;

  return (
    <div className="balance-hero" data-tone={headline.tone} data-length={hidden ? undefined : length}>
      {balanceArt}
      <div className="balance-tools">
        <span>Arch balance</span>
        <button onClick={onToggle} aria-label={hidden ? "Show balances" : "Hide balances"} aria-pressed={hidden}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {hidden && <path d="M3 3l18 18" />}
          </svg>
        </button>
        <button onClick={onRefresh} disabled={refreshing} title="Refresh balances" aria-label="Refresh balances">
          <span className={refreshing ? "refresh-icon spinning" : "refresh-icon"}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-3.6-7.2" />
              <polyline points="21 4 21 10 15 10" />
            </svg>
          </span>
        </button>
      </div>
      <div className="balance-amount" data-private={hidden} title={hidden ? undefined : headline.primary}>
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
