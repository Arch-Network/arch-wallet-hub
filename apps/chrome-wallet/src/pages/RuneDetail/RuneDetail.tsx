/**
 * Rune detail page.
 *
 * URL: /rune/:runeId (rune id is the canonical "block:tx" form)
 *
 * Parity with TokenDetail (the APL token screen): a hero with the
 * rune symbol + held balance, Send / Receive actions, a "Recent
 * Activity" feed sourced from `/bitcoin/address/:a/rune-transactions`
 * filtered to this rune, and an expandable Details block backed by
 * `/bitcoin/runes/:rune` (divisibility, supply, etching).
 *
 * Visual classes are reused verbatim from TokenDetail (`token-detail-*`)
 * so spacing/typography stay a single source of truth.
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { getIndexer } from "../../utils/indexer";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { signerInfo } from "../../wallets/capabilities";
import { isEmptyResultError, loadFailureMessage } from "../../utils/load-failure";
import { useBackOr } from "../../utils/back-navigation";
import { AddressGapNotice } from "../../components/AddressGapNotice";
import { runeViewFromResults, type RuneView } from "./rune-view";
import { formatRuneAmount } from "../../utils/runes-format";
import { runeRowLabel, formatRuneDelta } from "../../utils/rune-history";
import { ActivityRow, type ActivityRowTx } from "../../components/ActivityRow";
import CopyButton from "../../components/CopyButton";
import ArchIcon from "../../components/ArchIcon";

function settle<T>(p: Promise<T>): Promise<PromiseSettledResult<T>> {
  return p.then(
    (value) => ({ status: "fulfilled", value }) as const,
    (reason: unknown) => ({ status: "rejected", reason }) as const,
  );
}

function BackArrow() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

function ExplorerIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  );
}

function ReceiveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </svg>
  );
}

export default function RuneDetail() {
  const navigate = useNavigate();
  const goBack = useBackOr("/");
  const { runeId: runeIdParam } = useParams<{ runeId: string }>();
  const runeId = decodeURIComponent(runeIdParam ?? "");
  const { activeAccount, state } = useWallet();

  const [view, setView] = useState<RuneView | null>(null);
  const [transactions, setTransactions] = useState<ActivityRowTx[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingTxs, setLoadingTxs] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [txsError, setTxsError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [txReloadKey, setTxReloadKey] = useState(0);

  const network = state.network;
  const isTestnet = network === "testnet4";
  const btcExplorer = isTestnet
    ? "https://mempool.space/testnet4/tx/"
    : "https://mempool.space/tx/";
  // Runes live at the ordinals address, encoded for the network now
  // selected (same address the Dashboard reads).
  const ordinalsAddress = activeAccount
    ? resolveAccountAddresses(activeAccount, network).ordinals
    : null;
  const canSign = activeAccount ? signerInfo(activeAccount).canSign : false;

  useEffect(() => {
    if (!activeAccount || !runeId) return;

    let cancelled = false;
    setView(null);
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const indexer = await getIndexer();
        // Balance + metadata in parallel; metadata is best-effort so a
        // missing/odd rune-metadata endpoint doesn't blank the page.
        const [balRes, metaRes] = await Promise.all([
          ordinalsAddress ? settle(indexer.getBtcAddressRunes(ordinalsAddress)) : undefined,
          settle(indexer.getBtcRune(runeId)),
        ]);
        if (cancelled) return;

        const result = runeViewFromResults(runeId, balRes, metaRes);
        if (result.kind === "ok") setView(result.view);
        // Not found leaves `view` null with no error: no retry offered.
        else if (result.kind === "error") setError(loadFailureMessage(result.error, "this rune"));
        setLoading(false);
      } catch (e: unknown) {
        if (cancelled) return;
        setError(loadFailureMessage(e, "this rune"));
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeAccount?.id, ordinalsAddress, runeId, network, reloadKey]);

  const hasView = view !== null;
  const divisibility = view?.divisibility;
  useEffect(() => {
    setTxsError(null);
    // Wait for the rune so amounts are read with its divisibility.
    if (loading) return;
    if (!hasView || !ordinalsAddress || !runeId) {
      setTransactions([]);
      setLoadingTxs(false);
      return;
    }

    let cancelled = false;
    setTransactions([]);
    setLoadingTxs(true);
    (async () => {
      try {
        const indexer = await getIndexer();
        const res = await indexer.getBtcAddressRuneTransactions(ordinalsAddress, {
          rune_id: runeId,
          limit: 50,
        });
        if (cancelled) return;
        const rows: ActivityRowTx[] = (res?.transactions ?? []).map((rt) => {
          const amt = formatRuneDelta(rt.delta, divisibility);
          return {
            txid: rt.txid,
            type: "btc" as const,
            // No `sats` field -> the row won't apply a BTC->USD subtitle.
            direction: amt?.direction ?? "neutral",
            label: runeRowLabel(rt),
            amountLabel: amt?.amountLabel,
            timestamp: rt.timestamp_ms != null ? String(rt.timestamp_ms) : "",
            status: rt.block_height != null ? "confirmed" : "pending",
            explorerUrl: `${btcExplorer}${rt.txid}`,
          };
        });
        setTransactions(rows);
        setLoadingTxs(false);
      } catch (e: unknown) {
        if (cancelled) return;
        setTransactions([]);
        if (!isEmptyResultError(e)) setTxsError(loadFailureMessage(e, "activity"));
        setLoadingTxs(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading, hasView, ordinalsAddress, runeId, divisibility, btcExplorer, txReloadKey]);

  const handleSend = useCallback(() => {
    navigate(`/send-rune/${encodeURIComponent(runeId)}`);
  }, [navigate, runeId]);

  const handleReceive = useCallback(() => {
    navigate("/receive");
  }, [navigate]);

  const header = (title: string) => (
    <div className="token-list-header">
      <button className="back-link" onClick={goBack}>
        <BackArrow />
        <span>Back</span>
      </button>
      <div className="section-title" style={{ margin: 0 }}>{title}</div>
      <div style={{ width: 60 }} />
    </div>
  );

  if (loading) {
    return (
      <>
        {header("Rune")}
        <div className="spinner-center">
          <div className="spinner" />
        </div>
      </>
    );
  }

  if (error || !view) {
    return (
      <>
        {header("Rune")}
        <div className="empty-state">
          <div className="empty-state-icon"><ArchIcon size={32} color="var(--color-usd)" /></div>
          <div>{error || "Rune not found"}</div>
          {error && (
            <button className="btn btn-secondary btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
              Retry
            </button>
          )}
        </div>
      </>
    );
  }

  const balanceLabel = view.balance
    ? formatRuneAmount(view.balance.amount, view.divisibility ?? 0)
    : view.balanceUnavailable || !ordinalsAddress
      ? "—"
      : "0";

  return (
    <>
      {header(view.spacedName)}
      {activeAccount && !ordinalsAddress && <AddressGapNotice account={activeAccount} network={network} />}

      <div className="token-detail-grid">
        <div className="token-detail-summary">
          <div className="token-detail-hero">
            <div
              className="token-detail-icon"
              style={{
                background: "color-mix(in srgb, var(--color-primary) 10%, transparent)",
                border: "1px solid color-mix(in srgb, var(--color-primary) 18%, transparent)",
                color: "var(--color-primary-text)",
                fontSize: 24,
              }}
            >
              {view.symbol || "\u16A0"}
            </div>
            <div className="token-detail-name">{view.spacedName}</div>
            <div className="token-detail-balance">
              {balanceLabel}
              {view.symbol && <span className="token-detail-balance-symbol"> {view.symbol}</span>}
            </div>
            {view.balanceUnavailable && (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Balance unavailable.{" "}
                <button className="link-btn" style={{ display: "inline", minHeight: 0, padding: 0 }} onClick={() => setReloadKey((k) => k + 1)}>
                  Retry
                </button>
              </div>
            )}
          </div>

          <div className="token-detail-actions">
            <button
              className="btn btn-primary token-detail-action-btn"
              onClick={handleSend}
              disabled={!canSign}
              title={canSign ? undefined : "Watch-only accounts can't send"}
            >
              <SendIcon />
              <span>Send</span>
            </button>
            <button className="btn btn-secondary token-detail-action-btn" onClick={handleReceive}>
              <ReceiveIcon />
              <span>Receive</span>
            </button>
          </div>
          {!canSign && (
            <div style={{ fontSize: 12, color: "var(--text-muted)", textAlign: "center" }}>
              Watch-only account: sending isn't available.
            </div>
          )}
        </div>

        <div className="token-detail-activity">
          <div className="section-title" style={{ marginTop: 0 }}>Recent Activity</div>
          <div className="card">
            {loadingTxs ? (
              <div className="spinner-center" style={{ padding: 12 }}>
                <div className="spinner" />
              </div>
            ) : txsError ? (
              <div style={{ padding: 12, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                <div>{txsError}</div>
                <button
                  className="btn btn-secondary btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() => setTxReloadKey((k) => k + 1)}
                >
                  Retry
                </button>
              </div>
            ) : transactions.length === 0 ? (
              <div style={{ padding: 12, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                {ordinalsAddress ? "No rune activity yet" : "No address on this network"}
              </div>
            ) : (
              transactions.map((tx) => (
                <ActivityRow key={tx.txid} tx={tx} variant="compact" />
              ))
            )}
          </div>
        </div>

        <div className="token-detail-extras">
          <button
            className="token-detail-toggle"
            onClick={() => setShowDetails((v) => !v)}
            aria-expanded={showDetails}
          >
            <span>Details</span>
            <span className={`token-detail-toggle-chevron${showDetails ? " open" : ""}`}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </span>
          </button>
          {showDetails && (
            <div className="card">
              <div className="token-detail-row">
                <span className="token-detail-label">Rune ID</span>
                <span className="token-detail-value">{view.runeId}</span>
                <CopyButton text={view.runeId} />
              </div>
              <div className="token-detail-row">
                <span className="token-detail-label">Divisibility</span>
                <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  {view.divisibility ?? "—"}
                </span>
              </div>
              {view.symbol && (
                <div className="token-detail-row">
                  <span className="token-detail-label">Symbol</span>
                  <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{view.symbol}</span>
                </div>
              )}
              {view.meta?.circulating && (
                <div className="token-detail-row">
                  <span className="token-detail-label">Circulating</span>
                  <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                    {formatRuneAmount(view.meta.circulating, view.divisibility ?? 0)}
                  </span>
                </div>
              )}
              {view.meta?.max_supply && (
                <div className="token-detail-row">
                  <span className="token-detail-label">Max supply</span>
                  <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                    {formatRuneAmount(view.meta.max_supply, view.divisibility ?? 0)}
                  </span>
                </div>
              )}
              {view.meta?.etching_txid && (
                <div className="token-detail-row">
                  <span className="token-detail-label">Etching</span>
                  <a
                    className="token-detail-value"
                    href={`${btcExplorer}${view.meta.etching_txid}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {view.meta.etching_txid}
                  </a>
                  <a
                    href={`${btcExplorer}${view.meta.etching_txid}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="View in explorer"
                    style={{ display: "flex", alignItems: "center", flexShrink: 0 }}
                  >
                    <ExplorerIcon />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
