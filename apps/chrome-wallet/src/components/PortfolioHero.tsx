/**
 * Home-screen headline. The wording comes from `describePortfolio`:
 * test assets are shown in BTC with no dollar value, an unreadable
 * balance says so (with Retry) instead of showing zero, and priced
 * totals name what they leave out. No 24h change is shown.
 */

import { useEffect, useState } from "react";
import { valuatePortfolio, type PortfolioValuation } from "../utils/prices";
import { describePortfolio, type HoldingsSnapshot } from "../utils/portfolio-summary";
import { formatUsd } from "../utils/format";
import RollingNumber from "./motion/RollingNumber";

export interface AllocationSegment {
  id: "btc" | "arch" | "apl";
  label: string;
  usd: number;
  percent: number;
}

/**
 * Splits a positive mainnet USD portfolio valuation into BTC, ARCH, and APL
 * allocation segments for the 3px hairline breakdown bar under the hero label.
 */
export function computeAllocationSegments(valuation: PortfolioValuation | null): AllocationSegment[] {
  if (!valuation || !Number.isFinite(valuation.totalUsd) || valuation.totalUsd <= 0) {
    return [];
  }
  const raw: Array<{ id: AllocationSegment["id"]; label: string; usd: number }> = [
    { id: "btc", label: "BTC", usd: Math.max(0, valuation.btcUsd) },
    { id: "arch", label: "ARCH", usd: Math.max(0, valuation.archUsd) },
    { id: "apl", label: "APL", usd: Math.max(0, valuation.tokenUsd) },
  ];
  const sum = raw.reduce((acc, item) => acc + item.usd, 0);
  if (sum <= 0) return [];
  return raw
    .filter((item) => item.usd > 0)
    .map((item) => ({
      ...item,
      percent: (item.usd / sum) * 100,
    }));
}

export function formatAllocationSummary(segments: AllocationSegment[]): string {
  return segments
    .map((seg) => `${seg.label} ${seg.percent.toFixed(1)}% (${formatUsd(seg.usd)})`)
    .join(" · ");
}

interface PortfolioHeroProps {
  snapshot: HoldingsSnapshot;
  tokens: { mint: string; balance: number; decimals: number }[];
  refreshing: boolean;
  onRefresh: () => void;
}

export default function PortfolioHero({ snapshot, tokens, refreshing, onRefresh }: PortfolioHeroProps) {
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
  const showUsdValuation = network === "mainnet" && headline.primary.startsWith("$");
  const allocationSegments = showUsdValuation ? computeAllocationSegments(valuation) : [];
  const allocationSummary = allocationSegments.length > 0 ? formatAllocationSummary(allocationSegments) : "";

  return (
    <div
      className="balance-hero"
      data-tone={headline.tone}
      data-unit={headline.primary.startsWith("$") ? "usd" : "text"}
    >
      <div className="balance-amount">
        <RollingNumber value={headline.primary} />
      </div>
      <div className="balance-label">
        <span>{headline.secondary}</span>
        <button
          className="refresh-btn"
          onClick={onRefresh}
          disabled={refreshing}
          title="Refresh balances"
          aria-label="Refresh balances"
        >
          <span className={refreshing ? "refresh-icon spinning" : "refresh-icon"}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ display: "block" }}
            >
              <path d="M21 12a9 9 0 1 1-3.6-7.2" />
              <polyline points="21 4 21 10 15 10" />
            </svg>
          </span>
        </button>
      </div>
      {allocationSegments.length > 0 && (
        <div
          className="balance-allocation"
          role="img"
          aria-label={`Holdings allocation: ${allocationSummary}`}
          title={allocationSummary}
        >
          {allocationSegments.map((seg) => (
            <span
              key={seg.id}
              className="balance-allocation-segment"
              data-asset={seg.id}
              style={{ width: `${seg.percent}%` }}
              title={`${seg.label}: ${seg.percent.toFixed(1)}% (${formatUsd(seg.usd)})`}
            />
          ))}
        </div>
      )}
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
