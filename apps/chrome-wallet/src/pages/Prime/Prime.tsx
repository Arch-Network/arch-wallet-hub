import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import ArchIcon from "../../components/ArchIcon";
import {
  formatBridgeStateLabel,
  formatMarginRatio,
  formatPrimePrice,
  formatPrimeSats,
  formatPrimeSignedUsd,
  formatPrimeSize,
  formatPrimeUsd,
  healthLabel,
  healthToneClass,
} from "../../prime/format";
import {
  ARCH_PRIME_APP_URL,
  LIQ_DISTANCE_WARNING_PCT,
  MARGIN_CRITICAL_PCT,
  MARGIN_WARNING_PCT,
  type PrimeBridgeItem,
  type PrimePosition,
} from "../../prime/types";
import { usePrimePortfolio } from "../../prime/usePrimePortfolio";
import { useWallet } from "../../hooks/useWallet";
import { isWatchAccount } from "../../state/types";
import "../../prime/PrimeSummaryCard.css";
import "./Prime.css";

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <span className={spinning ? "refresh-icon spinning" : "refresh-icon"}>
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
  );
}

function ExternalLinkIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, marginTop: 1 }}
    >
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

function PositionCard({ pos }: { pos: PrimePosition }) {
  const pnlClass = pos.unrealizedPnl > 0.005 ? "pos" : pos.unrealizedPnl < -0.005 ? "neg" : "flat";
  const modeLabel = pos.marginMode === "isolated" ? "Isolated" : "Cross";
  const levLabel = pos.leverage !== null ? `${pos.leverage.toFixed(1)}x` : "";
  const liqWarn =
    pos.liquidationDistancePct !== null && pos.liquidationDistancePct <= LIQ_DISTANCE_WARNING_PCT;
  const liqLabel =
    pos.liquidationDistancePct !== null
      ? `Liq. Price (${pos.liquidationDistancePct.toFixed(1)}%)`
      : "Est. Liq.";

  return (
    <div className="prime-position-card">
      <div className="prime-pos-top">
        <div className="prime-pos-left">
          <span className="prime-pos-symbol">{pos.symbol}</span>
          <span className={`prime-side-pill ${pos.side}`}>{pos.side === "long" ? "Long" : "Short"}</span>
          <span className="prime-mode-pill">
            {levLabel ? `${modeLabel} ${levLabel}` : modeLabel}
          </span>
        </div>
        <div className={`prime-pos-pnl-main ${pnlClass}`}>
          {formatPrimeSignedUsd(pos.unrealizedPnl)}
        </div>
      </div>

      <div className="prime-pos-grid">
        <div>
          <div className="prime-pos-cell-label">Size</div>
          <div className="prime-pos-cell-val">{formatPrimeSize(pos.size, pos.sizeUnit)}</div>
        </div>
        <div>
          <div className="prime-pos-cell-label">
            {pos.marginMode === "isolated" ? "Margin" : "Mark Price"}
          </div>
          <div className="prime-pos-cell-val">
            {pos.marginMode === "isolated"
              ? formatPrimeUsd(pos.margin)
              : formatPrimePrice(pos.markPrice)}
          </div>
        </div>
        <div>
          <div className="prime-pos-cell-label">{liqLabel}</div>
          <div className={`prime-pos-cell-val ${liqWarn ? "liq-warn" : ""}`}>
            {pos.liquidationPrice !== null ? formatPrimePrice(pos.liquidationPrice) : "None"}
          </div>
        </div>
      </div>
    </div>
  );
}

function BridgeRow({ item }: { item: PrimeBridgeItem }) {
  const kindLabel = item.kind === "deposit" ? "Deposit" : "Withdrawal";
  const destLabel = item.destination
    ? `To ${item.destination.charAt(0).toUpperCase() + item.destination.slice(1)}`
    : null;
  const confLabel =
    item.pending && item.confirmations !== null
      ? `${item.confirmations} confirmation${item.confirmations === 1 ? "" : "s"}`
      : null;
  const subParts = [destLabel, confLabel].filter(Boolean);

  return (
    <div className="prime-bridge-row">
      <div>
        <div className="prime-bridge-main">
          {kindLabel} {formatPrimeSats(item.amountSats)}
        </div>
        <div className="prime-bridge-sub">
          {subParts.length > 0 ? subParts.join(" · ") : item.state}
        </div>
      </div>
      <span className={`prime-status-pill ${item.pending ? "pending" : "settled"}`}>
        {formatBridgeStateLabel(item.state)}
      </span>
    </div>
  );
}

const BRIDGE_REFRESH_MS = 30_000;

function FundActions() {
  const navigate = useNavigate();
  const { activeAccount } = useWallet();
  if (!activeAccount || isWatchAccount(activeAccount)) return null;
  return (
    <div className="prime-fund-actions">
      <button type="button" className="btn btn-primary" onClick={() => navigate("/prime/fund?tab=deposit")}>
        Deposit / Fund
      </button>
      <button type="button" className="btn btn-secondary" onClick={() => navigate("/prime/fund?tab=withdraw")}>
        Withdraw
      </button>
    </div>
  );
}

export default function Prime() {
  const navigate = useNavigate();
  const { snapshot, loading, refreshing, refresh } = usePrimePortfolio();

  // Follow the bridge while something is on its way, or was just sent from the fund page.
  const justFunded = (useLocation().state as { watchBridge?: boolean } | null)?.watchBridge === true;
  const watchBridge = justFunded || (snapshot?.pendingBridgeCount ?? 0) > 0;
  useEffect(() => {
    if (!watchBridge) return;
    const timer = setInterval(() => void refresh(), BRIDGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [watchBridge, refresh]);

  const header = (
    <div className="prime-page-head">
      <div className="prime-page-title-group">
        <span className="prime-mark-badge">
          <ArchIcon size={14} color="var(--color-brand)" />
        </span>
        <h1 className="prime-page-title">Arch Prime</h1>
      </div>
      {snapshot?.status !== "testnet" && (
        <button
          type="button"
          className="prime-refresh-btn"
          onClick={() => void refresh()}
          disabled={loading || refreshing}
          title="Refresh Arch Prime portfolio"
          aria-label="Refresh Arch Prime portfolio"
        >
          <RefreshIcon spinning={loading || refreshing} />
        </button>
      )}
    </div>
  );

  if (loading && !snapshot) {
    return (
      <div className="prime-page">
        {header}
        <div className="prime-hero-card">
          <div className="skeleton skeleton-text" style={{ width: "38%", height: 14 }} />
          <div className="skeleton skeleton-text" style={{ width: "55%", height: 28 }} />
          <div className="prime-stat-grid">
            <div className="skeleton" style={{ height: 42, borderRadius: 10 }} />
            <div className="skeleton" style={{ height: 42, borderRadius: 10 }} />
            <div className="skeleton" style={{ height: 42, borderRadius: 10 }} />
          </div>
        </div>
      </div>
    );
  }

  if (snapshot?.status === "testnet") {
    return (
      <div className="prime-page">
        {header}
        <div className="prime-testnet-card" data-testid="prime-testnet-notice">
          <span className="prime-testnet-badge">Mainnet Only</span>
          <div className="prime-empty-title">Arch Prime is on Mainnet</div>
          <div className="prime-empty-copy">
            You are currently viewing Testnet4. Switch to Mainnet in the header or Settings to read
            your Arch Prime perps equity, margin health, and BTC bridge status.
          </div>
          <button
            type="button"
            className="prime-external-cta"
            onClick={() => navigate("/settings")}
          >
            Open Network Settings
          </button>
          <a
            className="prime-empty-link"
            href={ARCH_PRIME_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            app.arch.network
          </a>
        </div>
      </div>
    );
  }

  if (snapshot?.status === "error") {
    return (
      <div className="prime-page">
        {header}
        <div className="prime-empty-card" data-testid="prime-error-state">
          <div className="prime-empty-icon">
            <ArchIcon size={24} color="var(--color-brand)" />
          </div>
          <div className="prime-empty-title">Could not load Arch Prime</div>
          <div className="prime-empty-copy">
            {snapshot.error || "Arch Prime data is temporarily unavailable. Try again in a moment."}
          </div>
          <button
            type="button"
            className="prime-external-cta"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            {refreshing ? "Retrying..." : "Retry"}
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot || snapshot.status === "empty") {
    return (
      <div className="prime-page">
        {header}
        <div className="prime-empty-card" data-testid="prime-empty-state">
          <div className="prime-empty-icon">
            <ArchIcon size={24} color="var(--color-brand)" />
          </div>
          <div className="prime-empty-title">No active Arch Prime positions</div>
          <div className="prime-empty-copy">
            Your active wallet has no open perpetuals positions or pending BTC bridge settlements on
            Arch Prime.
          </div>
          <FundActions />
          <a
            className="prime-external-cta secondary"
            href={ARCH_PRIME_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Arch Prime
            <ExternalLinkIcon />
          </a>
          <span className="prime-empty-link">app.arch.network</span>
        </div>
      </div>
    );
  }

  const account = snapshot.account;
  const tone = healthToneClass(snapshot.health);
  const pnl = account?.unrealizedPnl ?? 0;
  const pnlClass = pnl > 0.005 ? "pos" : pnl < -0.005 ? "neg" : "flat";
  const meterPct =
    account?.marginRatioPct === null
      ? 100
      : Math.max(0, Math.min(100, account?.marginRatioPct ?? 0));
  const positions = account?.positions ?? [];
  const openOrdersCount = account?.openOrdersCount ?? 0;
  const bridgeItems = snapshot.bridgeHistory.slice(0, 5);
  const readiness = snapshot.bridgeReadiness;
  const bridgePaused = readiness && (readiness.depositsPaused || readiness.withdrawalsPaused);

  const needsMargin = snapshot.health === "critical" || snapshot.health === "warning";
  const ctaLabel = needsMargin ? "Manage Margin on Arch Prime" : "Open Arch Prime";

  return (
    <div className="prime-page" data-testid="prime-active-view">
      {header}

      {snapshot.health === "critical" && (
        <div className="prime-risk-banner danger" role="alert" data-testid="prime-risk-banner">
          <WarningIcon />
          <div>
            <strong>High liquidation risk.</strong> Margin ratio is at{" "}
            {formatMarginRatio(account?.marginRatioPct ?? null)}. Add collateral or reduce positions
            on Arch Prime.
          </div>
        </div>
      )}

      {snapshot.health === "warning" && (
        <div className="prime-risk-banner warn" role="status" data-testid="prime-risk-banner">
          <WarningIcon />
          <div>
            <strong>Margin health warning.</strong> Margin ratio is at{" "}
            {formatMarginRatio(account?.marginRatioPct ?? null)}. Review open positions on Arch
            Prime.
          </div>
        </div>
      )}

      <div className="prime-layout-grid">
        <div className="prime-layout-col">
          {account && (
            <div className="prime-hero-card">
              <div className="prime-hero-top">
                <div>
                  <div className="prime-hero-label">Perps Account Equity</div>
                  <div className="prime-hero-equity">{formatPrimeUsd(account.equity)}</div>
                  <div className="prime-hero-pnl-row">
                    <span className="prime-hero-pnl-label">Unrealized PnL</span>
                    <span className={`prime-hero-pnl-val ${pnlClass}`}>
                      {formatPrimeSignedUsd(pnl)}
                    </span>
                  </div>
                </div>
                <span className={`prime-health-pill ${tone}`}>{healthLabel(snapshot.health)}</span>
              </div>

              <div className="prime-stat-grid">
                <div className="prime-stat-box">
                  <div className="prime-stat-label">Free Collateral</div>
                  <div className="prime-stat-value">{formatPrimeUsd(account.freeCollateral)}</div>
                </div>
                <div className="prime-stat-box">
                  <div className="prime-stat-label">Withdrawable</div>
                  <div className="prime-stat-value">{formatPrimeUsd(account.withdrawable)}</div>
                </div>
                <div className="prime-stat-box">
                  <div className="prime-stat-label">Maint. Margin</div>
                  <div className="prime-stat-value">
                    {formatPrimeUsd(account.maintenanceMargin)}
                  </div>
                </div>
              </div>

              <div className="prime-health-box">
                <div className="prime-health-head">
                  <span className="prime-health-label">Margin Ratio</span>
                  <span className={`prime-health-ratio ${tone}`}>
                    {formatMarginRatio(account.marginRatioPct)}
                  </span>
                </div>
                <div className="prime-meter-track" aria-hidden="true">
                  <div className={`prime-meter-fill ${tone}`} style={{ width: `${meterPct}%` }} />
                </div>
                <div className="prime-health-foot">
                  <span>
                    {snapshot.health === "healthy"
                      ? `Init. margin ${formatPrimeUsd(account.initialMargin)}`
                      : `Warning ${MARGIN_WARNING_PCT}% · Critical ${MARGIN_CRITICAL_PCT}%`}
                  </span>
                  <span>
                    {snapshot.health === "healthy"
                      ? `Isolated ${formatPrimeUsd(account.isolatedMargin)}`
                      : "100% = Liq."}
                  </span>
                </div>
              </div>
            </div>
          )}

          <FundActions />

          <a
            className={needsMargin ? "prime-external-cta" : "prime-external-cta secondary"}
            href={ARCH_PRIME_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {ctaLabel}
            <ExternalLinkIcon />
          </a>
        </div>

        <div className="prime-layout-col">
          <div>
            <div className="prime-section-head">
              <span className="prime-section-title">Open Positions</span>
              <span className="prime-section-count">
                {positions.length} open
                {openOrdersCount > 0
                  ? ` · ${openOrdersCount} resting order${openOrdersCount === 1 ? "" : "s"}`
                  : ""}
              </span>
            </div>
            {positions.length > 0 ? (
              <div className="prime-list">
                {positions.map((pos) => (
                  <PositionCard key={`${pos.market}-${pos.marginMode}`} pos={pos} />
                ))}
              </div>
            ) : (
              <div className="prime-bridge-card">
                <div className="prime-muted-empty">No open perpetuals positions</div>
              </div>
            )}
          </div>

          {(bridgeItems.length > 0 || bridgePaused) && (
            <div>
              <div className="prime-section-head">
                <span className="prime-section-title">BTC Bridge Activity</span>
                <span className="prime-section-count">
                  {snapshot.pendingBridgeCount > 0
                    ? `${snapshot.pendingBridgeCount} pending`
                    : `${bridgeItems.length} recent`}
                </span>
              </div>
              {bridgePaused && (
                <div className="prime-bridge-notice" role="status">
                  {readiness.depositsPaused && readiness.withdrawalsPaused
                    ? "BTC deposits and withdrawals are currently paused on Arch Prime."
                    : readiness.depositsPaused
                      ? "BTC deposits are currently paused on Arch Prime."
                      : "BTC withdrawals are currently paused on Arch Prime."}
                </div>
              )}
              {bridgeItems.length > 0 && (
                <div className="prime-bridge-card">
                  {bridgeItems.map((item) => (
                    <BridgeRow key={item.id} item={item} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
