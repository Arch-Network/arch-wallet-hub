import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { useBtcUsdPrice } from "../../hooks/useBtcUsdPrice";
import { getIndexer, type AccountTokensResponse } from "../../utils/indexer";
import { aplTokenOwnerAddress } from "../../utils/account-arch-address";
import { isEmptyResultError, loadFailureMessage } from "../../utils/load-failure";
import { enrichIndexerTokens } from "../../utils/enrich-token";
import { formatUsd } from "../../utils/format";
import { tokenUsdValue, usdPerUnitForMint } from "../../utils/token-usd";
import ArchIcon from "../../components/ArchIcon";
import { TokenIcon } from "../../components/TokenIcon";

interface TokenHolding {
  mint: string;
  symbol: string;
  name: string;
  balance: number;
  decimals: number;
  uiAmount: string;
  image?: string;
  tokenAccount: string;
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function BackArrow() {
  // Standard back chevron, matching the shared BackBar affordance.
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

export default function TokenList() {
  const navigate = useNavigate();
  const { activeAccount, state } = useWallet();
  const { price: btcUsd } = useBtcUsdPrice();
  const [tokens, setTokens] = useState<TokenHolding[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");

  const ownerAddress = activeAccount ? aplTokenOwnerAddress(activeAccount) : "";

  useEffect(() => {
    if (!activeAccount) return;
    let cancelled = false;
    // Drop the previous account's list so it can't show under this one.
    setTokens([]);
    setLoadError(null);
    setLoading(true);
    (async () => {
      try {
        const indexer = await getIndexer();
        let rawTokens: AccountTokensResponse["tokens"] = [];
        try {
          const res = await indexer.getAccountTokens(ownerAddress);
          rawTokens = res?.tokens ?? [];
        } catch (e) {
          // The indexer 404s an account it has never seen: no tokens yet.
          if (!isEmptyResultError(e)) throw e;
        }
        const enriched = await enrichIndexerTokens(rawTokens, state.network, indexer);
        if (cancelled) return;
        setTokens(enriched);
      } catch (e) {
        if (cancelled) return;
        setLoadError(loadFailureMessage(e, "your tokens"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeAccount?.id, ownerAddress, state.network, reloadKey]);

  const filtered = useMemo(() => {
    if (!searchQuery.trim()) return tokens;
    const q = searchQuery.toLowerCase();
    return tokens.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.symbol.toLowerCase().includes(q) ||
        t.mint.toLowerCase().includes(q),
    );
  }, [tokens, searchQuery]);

  if (loading) {
    return (
      <>
        <div className="token-list-header">
          <button className="back-link" onClick={() => navigate("/dashboard")}>
            <BackArrow />
            <span>Back</span>
          </button>
          <div className="section-title" style={{ margin: 0 }}>APL Tokens</div>
          <div style={{ width: 60 }} />
        </div>
        <div className="spinner-center">
          <div className="spinner" />
        </div>
      </>
    );
  }

  if (loadError) {
    return (
      <>
        <div className="token-list-header">
          <button className="back-link" onClick={() => navigate("/dashboard")}>
            <BackArrow />
            <span>Back</span>
          </button>
          <div className="section-title" style={{ margin: 0 }}>APL Tokens</div>
          <div style={{ width: 60 }} />
        </div>
        <div className="empty-state">
          <div className="empty-state-icon"><ArchIcon size={32} color="var(--color-usd)" /></div>
          <div>{loadError}</div>
          <button className="btn btn-secondary btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </button>
        </div>
      </>
    );
  }

  if (tokens.length === 0) {
    return (
      <>
        <div className="token-list-header">
          <button className="back-link" onClick={() => navigate("/dashboard")}>
            <BackArrow />
            <span>Back</span>
          </button>
          <div className="section-title" style={{ margin: 0 }}>APL Tokens</div>
          <div style={{ width: 60 }} />
        </div>
        <div className="empty-state">
          <div className="empty-state-icon"><ArchIcon size={32} color="var(--color-usd)" /></div>
          <div>No APL tokens found</div>
          <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Tokens on the Arch network will appear here once you receive them.
          </p>
        </div>
      </>
    );
  }

  const showSearch = tokens.length >= 5;
  const countLabel = searchQuery.trim()
    ? `${filtered.length} of ${tokens.length} tokens`
    : `${tokens.length} token${tokens.length !== 1 ? "s" : ""}`;

  return (
    <>
      <div className="token-list-header">
        <button className="back-link" onClick={() => navigate("/dashboard")}>
          <BackArrow />
          <span>Back</span>
        </button>
        <div className="section-title" style={{ margin: 0 }}>APL Tokens</div>
        <div style={{ width: 60 }} />
      </div>
      <div className="token-count">{countLabel}</div>

      {showSearch && (
        <div className="token-search-wrap">
          <span className="token-search-icon"><SearchIcon /></span>
          <input
            className="token-search-input"
            type="text"
            placeholder="Search by name, symbol, or mint…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button className="token-search-clear" onClick={() => setSearchQuery("")} aria-label="Clear search">
              ✕
            </button>
          )}
        </div>
      )}

      <div className="card">
        {filtered.length === 0 ? (
          <div style={{ padding: 16, textAlign: "center", color: "var(--text-muted)", fontSize: 12, overflowWrap: "anywhere" }}>
            No tokens match "{searchQuery}"
          </div>
        ) : (
          filtered.map((tk) => {
            const usd = tokenUsdValue(
              tk.balance,
              tk.decimals,
              usdPerUnitForMint(tk.mint, state.network, btcUsd),
            );
            return (
              <div
                key={tk.mint}
                className="token-row"
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/tokens/${encodeURIComponent(tk.mint)}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    navigate(`/tokens/${encodeURIComponent(tk.mint)}`);
                  }
                }}
              >
                <TokenIcon
                  image={tk.image}
                  symbol={tk.symbol}
                  size={28}
                  wrapperClassName="asset-icon apl"
                />
                <div className="asset-info" style={{ flex: 1, minWidth: 0 }}>
                  <div className="asset-name">{tk.name}</div>
                  <div className="asset-sub">{tk.symbol}</div>
                </div>
                <div className="asset-balance-group">
                  <div className="asset-balance">{tk.uiAmount}</div>
                  {usd != null && <div className="asset-balance-usd">{formatUsd(usd)}</div>}
                </div>
                <div className="token-row-chevron">
                  <ChevronIcon />
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );
}
