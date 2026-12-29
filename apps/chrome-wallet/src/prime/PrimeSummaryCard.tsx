import { useNavigate } from "react-router-dom";
import ArchIcon from "../components/ArchIcon";
import {
  formatMarginRatio,
  formatPrimeSignedUsd,
  formatPrimeUsd,
  healthLabel,
  healthToneClass,
} from "./format";
import type { PrimePortfolioSnapshot } from "./types";
import type { UsePrimePortfolioResult } from "./usePrimePortfolio";
import "./PrimeSummaryCard.css";

function ChevronRight() {
  return (
    <span className="prime-chevron" aria-hidden="true">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </span>
  );
}

/** Something is at stake in Arch Prime: a balance, a position, or a transfer on its way. */
export function hasPrimeActivity(snapshot: PrimePortfolioSnapshot | null): boolean {
  if (snapshot?.status !== "ok") return false;
  const { account, pendingBridgeCount } = snapshot;
  return (account !== null && (account.positions.length > 0 || account.equity > 0)) || pendingBridgeCount > 0;
}

/**
 * Arch Prime on Home: equity and health while there is something there,
 * else (nothing yet, Testnet, loading, or a failed read) one line to /prime.
 */
export default function PrimeSummaryCard({ portfolio }: { portfolio: UsePrimePortfolioResult }) {
  const navigate = useNavigate();
  const { snapshot, loading } = portfolio;

  if (!snapshot || !hasPrimeActivity(snapshot)) {
    const subLabel =
      snapshot?.status === "testnet"
        ? "Mainnet only"
        : loading
          ? "Loading…"
          : "Perps and lending";
    return (
      <div className="section">
        <button
          type="button"
          className="prime-summary-card slim"
          onClick={() => navigate("/prime")}
          data-testid="prime-summary-slim"
        >
          <div className="prime-summary-brand">
            <span className="prime-mark-badge">
              <ArchIcon size={14} color="var(--color-brand)" />
            </span>
            <span className="prime-summary-title">Arch Prime</span>
          </div>
          <div className="prime-summary-right">
            <span className="prime-summary-slim-sub">{subLabel}</span>
            <ChevronRight />
          </div>
        </button>
      </div>
    );
  }

  const account = snapshot.account;
  const tone = healthToneClass(snapshot.health);
  const posCount = account?.positions.length ?? 0;
  const pnl = account?.unrealizedPnl ?? 0;
  const pnlClass = pnl > 0.005 ? "pos" : pnl < -0.005 ? "neg" : "flat";
  const pendingCount = snapshot.pendingBridgeCount;

  return (
    <div className="section">
      <button
        type="button"
        className="prime-summary-card"
        onClick={() => navigate("/prime")}
        data-testid="prime-summary-card"
      >
        <div className="prime-summary-top">
          <div className="prime-summary-brand">
            <span className="prime-mark-badge">
              <ArchIcon size={14} color="var(--color-brand)" />
            </span>
            <span className="prime-summary-title">Arch Prime</span>
          </div>
          <div className="prime-summary-right">
            <span className={`prime-health-pill ${tone}`}>{healthLabel(snapshot.health)}</span>
            <ChevronRight />
          </div>
        </div>

        <div className="prime-summary-metrics">
          <div className="prime-summary-equity">{formatPrimeUsd(account?.equity ?? 0)}</div>
          {posCount > 0 && (
            <div className={`prime-summary-pnl ${pnlClass}`}>
              {formatPrimeSignedUsd(pnl)} PnL
            </div>
          )}
        </div>

        <div className="prime-summary-meta">
          <div className="prime-summary-meta-left">
            <span>
              {posCount === 1 ? "1 position" : `${posCount} positions`}
            </span>
            {account && posCount > 0 && (
              <>
                <span className="prime-dot-sep" aria-hidden="true" />
                <span>Margin {formatMarginRatio(account.marginRatioPct)}</span>
              </>
            )}
          </div>
          {pendingCount > 0 && (
            <span className="prime-bridge-chip">
              {pendingCount === 1 ? "1 bridge pending" : `${pendingCount} bridge pending`}
            </span>
          )}
        </div>
      </button>
    </div>
  );
}
