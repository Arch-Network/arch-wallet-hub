import { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { useUsdPrices } from "../../hooks/useUsdPrices";
import { useWideMode } from "../../hooks/useWideMode";
import { useRetryCountdown } from "../../hooks/useRetryCountdown";
import {
  getIndexer,
  isIndexerAuthError,
  isIndexerNotFoundError,
  isIndexerRateLimitError,
  type BtcAddressRuneBalance,
  type IndexerClient
} from "../../utils/indexer";
import { formatRuneAmount, labelForRune } from "../../utils/runes-format";
import { fetchWalletOverview } from "../../utils/wallet-overview";
import { fetchBtcHoldings, type AddressSats } from "../../utils/btc-holdings";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { rememberShownError } from "../../utils/hub-error";
import { hubRetryAfterMs } from "../../utils/hub-rate-limit";
import { localArchAddress } from "../../utils/account-arch-address";
import { formatAmountText, formatBtc, formatBtcAmount, timestampToMs, formatBtcUsd, formatUsd } from "../../utils/format";
import { rawTokenAmountToInput } from "../../utils/send-amounts";
import { tokenUsdValue, usdPerUnitForMint } from "../../utils/token-usd";
import { enrichIndexerTokens, type EnrichedToken } from "../../utils/enrich-token";
import { resolveBtcTxTimestampMs } from "../../utils/btc-timestamps";
import { txHasRunestone } from "../../utils/btc-tx-classify";
import { summarizeArchTx, type ArchTxSummary } from "../../utils/arch-tx-summary";
import { normalizeArchStatus } from "../../utils/tx-status";
import {
  configureSwapEngineFromAppState,
} from "../../utils/swap-engine";
import AssetTabs from "../../components/AssetTabs";
import PortfolioHero from "../../components/PortfolioHero";
import { AddressGapNotice } from "../../components/AddressGapNotice";
import { LegacyAddressNotice } from "../../components/LegacyAddressNotice";
import { signerInfo } from "../../wallets/capabilities";
import { BtcAddressBreakdown } from "./BtcAddressBreakdown";
import NativeAssetSheet from "./NativeAssetSheet";
import { AssetIcon, TokenIcon } from "../../components/TokenIcon";
import { ActivityRow, type ActivityRowTx } from "../../components/ActivityRow";
import ErrorBanner from "../../components/ErrorBanner";
import {
  getActiveTokenMorphMint,
  runViewTransition,
  setActiveTokenMorphMint,
} from "../../components/motion/viewTransition";
import PrimeSummaryCard, { hasPrimeActivity } from "../../prime/PrimeSummaryCard";
import { usePrimePortfolio } from "../../prime/usePrimePortfolio";
import { createFetchSequence } from "../../utils/fetch-sequence";

// Its own chunk: most visits to Home never open the gallery.
const Collectibles = lazy(() => import("../Collectibles/Collectibles"));

interface TokenBalance {
  mint: string;
  symbol: string;
  name: string;
  balance: number;
  decimals: number;
  uiAmount: string;
  image?: string;
}

type RecentTx = ActivityRowTx;

const DASHBOARD_FETCH_DEDUPE_MS = 30_000;
/** Retry delay for a rate limit that carries none, e.g. an upstream indexer throttle. */
const RATE_LIMIT_RETRY_FALLBACK_MS = 30_000;

/**
 * Props that make a non-button row behave like one: reachable by Tab
 * and activated by Enter or Space, keeping the row's own layout.
 */
function rowButtonProps(onActivate: (el?: HTMLElement | null) => void) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick: (e: { currentTarget: HTMLElement }) => onActivate(e.currentTarget),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onActivate(e.currentTarget);
      }
    },
  };
}

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="section-error" role="alert">
      <span>{message}</span>
      <button type="button" className="btn btn-sm btn-secondary" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function SkeletonHero() {
  return (
    <>
      <div className="balance-hero">
        <div className="skeleton skeleton-balance-label" />
        <div className="skeleton skeleton-balance" />
        <div className="skeleton skeleton-balance-label" />
      </div>
      <div className="dashboard-shell">
        <div className="action-bar">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton skeleton-action" />
          ))}
        </div>
      </div>
    </>
  );
}

function SkeletonRow() {
  return (
    <div className="asset-row">
      <div className="skeleton skeleton-icon" />
      <div className="asset-info">
        <div className="skeleton skeleton-text" style={{ width: "45%" }} />
        <div className="skeleton skeleton-text-sm" style={{ width: "25%" }} />
      </div>
      <div className="skeleton skeleton-text" style={{ width: 60, marginLeft: "auto" }} />
    </div>
  );
}

function Chevron() {
  return (
    <svg className="row-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function ActionIcon({ children }: { children: string }) {
  return (
    <span className="action-btn-icon">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={children} />
      </svg>
    </span>
  );
}

interface BtcTxDelta {
  direction: "in" | "out" | "unknown";
  /** Net change for this address in sats. Always >= 0 (sign comes from direction). */
  sats: number;
}

function parseRecentBtcTx(tx: any, walletAddress: string): BtcTxDelta {
  let sentSats = 0;
  let receivedSats = 0;
  const vin = Array.isArray(tx?.vin) ? tx.vin : [];
  const vout = Array.isArray(tx?.vout) ? tx.vout : [];
  const inputs = Array.isArray(tx?.input) ? tx.input : [];
  const outputs = Array.isArray(tx?.output) ? tx.output : [];

  for (const input of vin) {
    if (input?.prevout?.scriptpubkey_address === walletAddress) {
      sentSats += Number(input.prevout.value ?? 0);
    }
  }
  for (const input of inputs) {
    if (input?.previous_output_data?.script_pubkey_address === walletAddress) {
      sentSats += Number(input.previous_output_data.value ?? 0);
    }
  }
  for (const output of vout) {
    if (output?.scriptpubkey_address === walletAddress) {
      receivedSats += Number(output.value ?? 0);
    }
  }
  for (const output of outputs) {
    if (output?.script_pubkey_address === walletAddress) {
      receivedSats += Number(output.value ?? 0);
    }
  }

  const direction: BtcTxDelta["direction"] =
    sentSats > 0 ? "out" : receivedSats > 0 ? "in" : "unknown";
  const sats = sentSats > 0 ? Math.max(sentSats - receivedSats, 0) : receivedSats;

  return { direction, sats };
}

function buildBtcAmountLabel(direction: BtcTxDelta["direction"], sats: number): string | undefined {
  if (sats <= 0) return undefined;
  const sign = direction === "out" ? "-" : "+";
  return `${sign}${formatBtc(sats)}`;
}

function btcLabel(direction: BtcTxDelta["direction"], isRune: boolean): string {
  if (isRune) {
    if (direction === "in") return "Received Rune";
    if (direction === "out") return "Sent Rune";
    return "Rune Transfer";
  }
  if (direction === "in") return "Received BTC";
  if (direction === "out") return "Sent BTC";
  return "BTC Transaction";
}

function isBtcTxConfirmed(tx: any): boolean {
  if (typeof tx?.status === "object" && tx.status !== null) {
    return tx.status.confirmed === true;
  }
  return Boolean(tx?.block_height || tx?.blockHeight || tx?.confirmed);
}

/** The latest five Bitcoin transactions for one address, as activity rows. Empty on failure. */
async function recentBtcTxsFor(
  indexer: IndexerClient,
  address: string,
  btcExplorerBase: string,
  onError: (e: unknown) => void,
): Promise<RecentTx[]> {
  const items: RecentTx[] = [];
  try {
    const btcTxs = await indexer.getBtcAddressTxs(address);
    const rawList = (btcTxs ?? []).slice(0, 5);
    const fullTxs = await Promise.all(
      rawList.map(async (entry) => {
        // Mempool listings return minimal `{txid}` objects with
        // no `vin`/`vout`/`input`/`output`; the unconditional
        // "has txid -> use as-is" short-circuit left those rows
        // un-classifiable. Re-fetch when input/output arrays
        // are missing so rune detection + direction parsing
        // have something to work with.
        if (typeof entry === "object" && entry !== null && (entry as any).txid) {
          const obj = entry as any;
          const hasIO =
            Array.isArray(obj.vin) ||
            Array.isArray(obj.vout) ||
            Array.isArray(obj.input) ||
            Array.isArray(obj.output);
          if (hasIO) return obj;
          try {
            return await indexer.getBtcTransaction(obj.txid);
          } catch {
            return obj;
          }
        }
        const txid = typeof entry === "string" ? entry : null;
        if (!txid) return null;
        try {
          return await indexer.getBtcTransaction(txid);
        } catch {
          return { txid };
        }
      })
    );

    for (const tx of fullTxs) {
      const txid = tx?.txid as string | undefined;
      if (!txid) continue;
      const rawTimeMs = await resolveBtcTxTimestampMs(indexer, tx as Record<string, unknown>);
      // Clamp future timestamps. Same rationale as History.tsx:
      // a tx that has happened cannot legitimately display a
      // moment in the future, but indexer mempool views and
      // Bitcoin's loose block-time anti-malleability rules can
      // surface +N-minute drift.
      const nowMs = Date.now();
      const timeMs = rawTimeMs != null && rawTimeMs > nowMs ? nowMs : rawTimeMs;
      const { direction, sats } = parseRecentBtcTx(tx, address);
      // Detect rune transfers locally (OP_RETURN OP_13). Avoids
      // the misleading "BTC Transaction" label and suppresses
      // the ~dust+fee net debit, which would otherwise show as
      // an irrelevant "BTC moved" amount on a rune row.
      const isRune = txHasRunestone(tx);
      const showAmount = !isRune;
      items.push({
        txid,
        type: "btc",
        direction,
        sats: showAmount ? sats : 0,
        label: btcLabel(direction, isRune),
        amountLabel: showAmount ? buildBtcAmountLabel(direction, sats) : undefined,
        timestamp: timeMs != null ? String(timeMs) : undefined,
        status: isBtcTxConfirmed(tx) ? "confirmed" : "unconfirmed",
        explorerUrl: `${btcExplorerBase}${txid}`,
      });
    }
  } catch (e: any) {
    if (!isIndexerAuthError(e) && !isIndexerNotFoundError(e)) {
      console.warn("[Dashboard] getBtcAddressTxs failed:", e?.message);
      onError(e);
    }
  }
  return items;
}

export default function Dashboard() {
  const { activeAccount, state, loading: walletLoading } = useWallet();
  const navigate = useNavigate();
  const prices = useUsdPrices();
  const { btcUsd } = prices;
  // Matches the 880px breakpoint that flips the dashboard into a
  // two-column grid (`html[data-layout="fluid"] .dashboard-grid`).
  // Above that width the assets sit beside Recent activity, so there is
  // room for more of them before the "All tokens" row kicks in.
  const wideLayout = useWideMode(880);
  const inlineTokenCap = wideLayout ? 10 : 6;
  const prime = usePrimePortfolio();
  const primeActive = hasPrimeActivity(prime.snapshot);
  const [tab, setTab] = useState<"tokens" | "collectibles">("tokens");
  const [openAsset, setOpenAsset] = useState<"arch" | "btc" | null>(null);

  const [btcBalance, setBtcBalance] = useState<number | null>(null);
  const [btcPending, setBtcPending] = useState<number>(0);
  // Sats locked in inscription/rune/risky_rune outputs. Stays 0 on
  // mainnet during sync because the indexer omits protection fields
  // until it has the data.
  const [btcProtected, setBtcProtected] = useState<number>(0);
  // Per-address sats (null = couldn't be read) for accounts with more
  // than one Bitcoin address.
  const [btcByAddress, setBtcByAddress] = useState<Record<string, AddressSats | null>>({});
  // Aggregated rune balances for the active BTC address. Populated
  // by a best-effort fetch that runs alongside the wallet overview;
  // null = still loading, [] = no runes (hides the section).
  const [runes, setRunes] = useState<BtcAddressRuneBalance[] | null>(null);
  const [archLamports, setArchLamports] = useState<number | null>(null);
  // The key in use, which is the previous one while the user is viewing
  // it (LegacyAddressNotice), so Home shows the funds they came to move.
  const archAddress = activeAccount ? localArchAddress(activeAccount) : "";
  const [hidden, setHidden] = useState(() => {
    try { return window.localStorage?.getItem("arch_hide_balances") === "1"; }
    catch { return false; }
  });
  const toggleBalances = () => {
    try { window.localStorage?.setItem("arch_hide_balances", hidden ? "0" : "1"); }
    catch { /* Keep the toggle usable when storage is unavailable. */ }
    setHidden(!hidden);
  };
  const [tokens, setTokens] = useState<TokenBalance[] | null>(null);
  const [recentTxs, setRecentTxs] = useState<RecentTx[] | null>(null);

  const [overviewLoaded, setOverviewLoaded] = useState(false);
  const [tokensLoaded, setTokensLoaded] = useState(false);
  const [txsLoaded, setTxsLoaded] = useState(false);
  // The token list / recent activity couldn't be read and nothing is shown
  // in its place, so the section offers a retry instead of a skeleton.
  const [tokensError, setTokensError] = useState(false);
  const [txsError, setTxsError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyRetryAt, setBusyRetryAt] = useState<number | null>(null);
  const [airdropLoading, setAirdropLoading] = useState(false);
  const inFlightFetchKeyRef = useRef<string | null>(null);
  const lastFetchRef = useRef<{ key: string; at: number } | null>(null);
  // Only the newest load may write state; see utils/fetch-sequence.
  const fetchSeqRef = useRef(createFetchSequence());

  const markDashboardLoaded = useCallback(() => {
    setOverviewLoaded(true);
    setTokensLoaded(true);
    setTxsLoaded(true);
  }, []);

  // A relink can add addresses without changing any other account field.
  const btcAddressKey = activeAccount
    ? resolveAccountAddresses(activeAccount, state.network).all.join(",")
    : "";

  const fetchAll = useCallback(async (opts?: { noCache?: boolean }) => {
    if (!activeAccount) {
      // Whatever is still loading belongs to an account that is gone.
      fetchSeqRef.current.begin("");
      inFlightFetchKeyRef.current = null;
      setBusyRetryAt(null);
      // Not loaded yet is not "no account": zeros here would be kept as
      // the last good balance if the account's first read then fails.
      if (walletLoading) return;
      setBtcBalance(0);
      setBtcPending(0);
      setBtcProtected(0);
      setRunes([]);
      setArchLamports(0);
      setTokens([]);
      setRecentTxs([]);
      setTokensError(false);
      setTxsError(false);
      markDashboardLoaded();
      return;
    }
    const inputAddr = activeAccount.btcAddress;
    const archAddr = archAddress;
    const addresses = resolveAccountAddresses(activeAccount, state.network);
    const fetchKey = `${state.network}:${activeAccount.id}:${inputAddr}:${archAddr}:${btcAddressKey}`;
    const now = Date.now();
    if (!opts?.noCache) {
      if (inFlightFetchKeyRef.current === fetchKey) return;
      const lastFetch = lastFetchRef.current;
      if (lastFetch?.key === fetchKey && now - lastFetch.at < DASHBOARD_FETCH_DEDUPE_MS) {
        markDashboardLoaded();
        return;
      }
    }

    const { isCurrent, keyChanged } = fetchSeqRef.current.begin(fetchKey);
    if (keyChanged) {
      // A failed read keeps the last good data, which here belongs to
      // the previous account or network. Its "recently loaded" mark is
      // stale too: switching back must reload, not reuse cleared state.
      lastFetchRef.current = null;
      setBtcBalance(null);
      setBtcPending(0);
      setBtcProtected(0);
      setBtcByAddress({});
      setArchLamports(null);
      setTokens(null);
      setRunes(null);
      setRecentTxs(null);
      setAirdropLoading(false);
      setBusyRetryAt(null);
      setOverviewLoaded(false);
      setTokensLoaded(false);
      setTxsLoaded(false);
    }
    inFlightFetchKeyRef.current = fetchKey;
    setError(null);
    setTokensError(false);
    setTxsError(false);
    let busyForMs = null as number | null;
    const noteRateLimit = (e: unknown): boolean => {
      if (!isIndexerRateLimitError(e)) return false;
      busyForMs = Math.max(busyForMs ?? 0, hubRetryAfterMs(e) ?? RATE_LIMIT_RETRY_FALLBACK_MS);
      return true;
    };
    try {
      const indexer = await getIndexer();
      if (!isCurrent()) return;
      const btcIdentity = addresses.identity ?? addresses.all[0] ?? "";
      // Runes live at the ordinals address.
      const ordinalsAddress = addresses.ordinals;

    const isTestnetNetwork = state.network === "testnet4";
    const archExplorerBase = isTestnetNetwork
      ? "https://explorer.arch.network/testnet/tx/"
      : "https://explorer.arch.network/tx/";
    const btcExplorerBase = isTestnetNetwork
      ? "https://mempool.space/testnet4/tx/"
      : "https://mempool.space/tx/";

    // Fetch the raw account tokens once so the arch-tx classifier can
    // recognize CPI'd token movements into / out of the user's ATAs
    // (the source-of-truth signal for AMM swaps). Same response is
    // re-used by the token display flow below to avoid a duplicate
    // network call.
    let tokensFailed = false;
    const rawTokensPromise = indexer.getAccountTokens(archAddr || inputAddr).catch((e: any) => {
      if (!isIndexerAuthError(e) && !isIndexerNotFoundError(e)) {
        console.warn("[Dashboard] getAccountTokens failed:", e?.message);
        tokensFailed = true;
        noteRateLimit(e);
      }
      return null;
    });
    const enrichedTokensPromise = rawTokensPromise.then((res) =>
      enrichIndexerTokens(res?.tokens ?? [], state.network, indexer)
    );

    const overviewPromise = fetchWalletOverview(indexer, {
      inputAddress: inputAddr,
      archAccountAddress: archAddr,
      btcAddress: btcIdentity,
      noCache: opts?.noCache
    }).then(async (overview) => {
      // The overview already read the identity address; read the
      // account's other addresses (an Xverse payment address) too.
      const holdings = await fetchBtcHoldings(
        indexer,
        addresses.all,
        btcIdentity ? { [btcIdentity]: overview?.btc?.summary ?? null } : {},
      );
      if (!isCurrent()) return;
      // A failed or timed-out read is an unknown balance, not zero: keep
      // whatever was last shown (null renders as "Unavailable").
      const btcUnknown = addresses.all.length === 0 || holdings.unavailable.length === addresses.all.length;
      const archUnknown =
        !overview.arch.account && (overview.arch.accountTimedOut || !!overview.arch.accountError);
      const rateLimited = [
        overview.btc.summaryError,
        overview.arch.accountError,
        overview.arch.recentTransactionsError,
      ].filter(noteRateLimit).length > 0;
      if ((btcUnknown || archUnknown) && !rateLimited) {
        const shown = "Couldn't load your balances. Try again in a moment.";
        rememberShownError(shown, overview.arch.accountError, overview.btc.summaryError);
        setError(shown);
      }

      const lamports = overview?.arch?.account?.lamports_balance ?? 0;
      if (!btcUnknown) {
        setBtcBalance(holdings.confirmed);
        setBtcPending(holdings.pending);
        setBtcProtected(holdings.protected);
        setBtcByAddress(holdings.byAddress);
      }
      if (!archUnknown) setArchLamports(lamports);
      setOverviewLoaded(true);

      // Fetch aggregated rune balances in parallel with the rest of
      // the overview. Failure is silent (keeps the last list, else [])
      // because rune balances are an additive display surface -- if the
      // indexer hiccups, the user still sees BTC/Arch/tokens correctly.
      // The next refresh retries.
      if (ordinalsAddress) {
        indexer
          .getBtcAddressRunes(ordinalsAddress)
          .then((r) => {
            if (isCurrent()) setRunes(Array.isArray(r?.balances) ? r.balances : []);
          })
          .catch(() => {
            if (isCurrent()) setRunes((prev) => prev ?? []);
          });
      } else {
        setRunes([]);
      }

      // A transfer between the account's own addresses appears under
      // both; keep the first.
      let btcTxsFailed = false;
      const btcTxItems: RecentTx[] = [];
      const seenBtcTxids = new Set<string>();
      for (const address of addresses.all) {
        const items = await recentBtcTxsFor(indexer, address, btcExplorerBase, (e) => {
          btcTxsFailed = true;
          noteRateLimit(e);
        });
        for (const item of items) {
          if (seenBtcTxids.has(item.txid)) continue;
          seenBtcTxids.add(item.txid);
          btcTxItems.push(item);
        }
      }

      const rawArchTxs = overview?.arch?.recentTransactions?.transactions ?? [];
      if (overview?.arch?.recentTransactionsTimedOut) {
        console.warn("[Dashboard] Arch transactions timed out for", archAddr);
      }

      // Enrich each row with decoded instruction data + the full CPI
      // tree from /transactions/:txid. The tree is what lets the
      // summarizer recognize Token: Transfer instructions nested inside
      // custom programs (e.g. CLAMM swaps) — without it those rows fall
      // back to the generic "Custom Instruction" label. All five run in
      // parallel, capped to the same fast timeout as the rest of the
      // overview.
      const rawTokensResolved = await rawTokensPromise;
      const tokenAccountAddresses: string[] = [];
      for (const t of rawTokensResolved?.tokens ?? []) {
        const acct = (t as any)?.token_account_address;
        if (typeof acct === "string" && acct) tokenAccountAddresses.push(acct);
      }
      const tokenInfo = await enrichedTokensPromise.catch((): EnrichedToken[] => []);

      const detailedArchTxs = await Promise.all(
        rawArchTxs.slice(0, 5).map(async (tx: any) => {
          const [detail, tree] = await Promise.all([
            indexer.getTransactionDetail(tx.txid).catch(() => null),
            indexer.getTransactionTree(tx.txid).catch(() => null),
          ]);
          return {
            merged: { ...tx, ...((detail as Record<string, unknown>) ?? {}) },
            tree,
          };
        })
      );

      const archTxItems: RecentTx[] = detailedArchTxs
        .map(({ merged: tx, tree }): RecentTx => {
          const status = normalizeArchStatus(tx);
          const summary: ArchTxSummary = summarizeArchTx(
            { ...tx, status },
            archAddr,
            { tree, tokenAccounts: tokenAccountAddresses, tokens: tokenInfo },
          );
          return {
            txid: tx.txid,
            type: "arch",
            direction: summary.direction,
            label: summary.label,
            amountLabel: summary.amountLabel,
            timestamp: tx.created_at,
            status,
            explorerUrl: `${archExplorerBase}${tx.txid}`,
          };
        });

      const merged = [...archTxItems, ...btcTxItems];
      merged.sort((a, b) => {
        const ta = timestampToMs(a.timestamp) ?? 0;
        const tb = timestampToMs(b.timestamp) ?? 0;
        return tb - ta;
      });
      const archTxsFailed = Boolean(
        overview?.arch?.recentTransactionsTimedOut ||
        (overview?.arch?.recentTransactionsError &&
          !isIndexerAuthError(overview.arch.recentTransactionsError)),
      );
      if (!isCurrent()) return;
      if ((archTxsFailed || btcTxsFailed) && merged.length === 0) {
        setTxsError(true);
      } else {
        const keepLastActivity = busyForMs !== null;
        setRecentTxs((prev) => (keepLastActivity && prev ? prev : merged.slice(0, 5)));
      }
      setTxsLoaded(true);
    }).catch((e: any) => {
      const rateLimited = noteRateLimit(e);
      if (!isCurrent()) return;
      const msg = e?.message || "Failed to load balances";
      const isNetworkError = /fetch|network|ECONNREFUSED|abort/i.test(msg);
      if (!rateLimited && !isNetworkError) setError(msg);
      setTxsError(true);
      setOverviewLoaded(true);
      setTxsLoaded(true);
    });

    // Reuses the same enrichment the arch-tx classifier awaits above
    // (enrichedTokensPromise). Avoids a duplicate /accounts/:addr/tokens
    // round-trip on every dashboard render.
    // A failed read keeps the last good list; with none, the section
    // shows a retry row rather than claiming there are no tokens.
    const tokensPromise = rawTokensPromise.then(async () => {
      try {
        if (tokensFailed) {
          if (isCurrent()) setTokensError(true);
          return;
        }
        const enriched = await enrichedTokensPromise;
        if (isCurrent()) setTokens(enriched);
      } catch (e: any) {
        console.warn("[Dashboard] enrichIndexerTokens failed:", e?.message);
        if (isCurrent()) setTokensError(true);
      } finally {
        if (isCurrent()) setTokensLoaded(true);
      }
    });

      await Promise.allSettled([overviewPromise, tokensPromise]);
    } catch (e: any) {
      console.warn("[Dashboard] load failed:", e?.message);
      const rateLimited = noteRateLimit(e);
      if (isCurrent()) {
        if (!rateLimited) setError(e?.message || "Failed to load balances");
        setTokensError(true);
        setTxsError(true);
        markDashboardLoaded();
      }
    } finally {
      if (isCurrent()) {
        if (inFlightFetchKeyRef.current === fetchKey) {
          inFlightFetchKeyRef.current = null;
        }
        lastFetchRef.current = { key: fetchKey, at: Date.now() };
        setBusyRetryAt(busyForMs === null ? null : Date.now() + busyForMs);
      }
    }
  }, [
    activeAccount?.id,
    activeAccount?.btcAddress,
    archAddress,
    activeAccount?.publicKeyHex,
    btcAddressKey,
    markDashboardLoaded,
    state.network,
    walletLoading,
  ]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Leaving the page: whatever is still in flight has nowhere to land.
  useEffect(() => {
    const seq = fetchSeqRef.current;
    return () => {
      seq.reset();
      inFlightFetchKeyRef.current = null;
    };
  }, []);

  const busySeconds = useRetryCountdown(busyRetryAt, () => {
    void fetchAll({ noCache: true });
  });

  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setOverviewLoaded(false);
    setTokensLoaded(false);
    setTxsLoaded(false);
    await fetchAll({ noCache: true });
    setRefreshing(false);
  }, [fetchAll]);

  const handleAirdrop = useCallback(async () => {
    if (!archAddress) return;
    // The poll runs up to 30 s; stop writing once another account or
    // network is shown (or the page is gone).
    const isCurrent = fetchSeqRef.current.watchKey();
    setAirdropLoading(true);
    try {
      const indexer = await getIndexer();
      await indexer.requestFaucetAirdrop(archAddress);

      const prevLamports = archLamports ?? 0;
      const POLL_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
      for (const delay of POLL_DELAYS_MS) {
        await new Promise((r) => setTimeout(r, delay));
        if (!isCurrent()) return;
        try {
          const fresh = await indexer.getAccountSummary(archAddress);
          if (!isCurrent()) return;
          const newLamports = fresh?.lamports_balance ?? (fresh as any)?.lamports ?? 0;
          if (newLamports !== prevLamports) {
            setArchLamports(newLamports);
            break;
          }
        } catch (pollErr) {
          if (isIndexerAuthError(pollErr)) throw pollErr;
          if (!isIndexerNotFoundError(pollErr)) {
            console.warn("[Dashboard] faucet balance poll failed:", (pollErr as any)?.message);
          }
        }
      }
    } catch (e: any) {
      if (isCurrent()) setError(e?.message || "Airdrop failed");
    } finally {
      if (isCurrent()) setAirdropLoading(false);
    }
  }, [archAddress, archLamports]);

  const retryLoad = useCallback(() => {
    void fetchAll({ noCache: true });
  }, [fetchAll]);

  const isTestnet = state.network === "testnet4";
  // A balance that failed to load stays null; it renders as
  // "Unavailable", never as zero. While a rate-limit retry is pending
  // it is still loading, so it keeps the skeleton instead.
  const retryPending = busyRetryAt !== null && (btcBalance === null || archLamports === null);
  const balancesReady = overviewLoaded && !retryPending;
  const archUnavailable = archLamports === null;
  // While a rate-limit retry is pending a missing section is still loading.
  const showTokensError = tokensLoaded && tokens === null && tokensError && busyRetryAt === null;
  const showTxsError = txsLoaded && recentTxs === null && txsError && busyRetryAt === null;
  // Stable between renders so the hero doesn't re-value on every countdown tick.
  const heroTokens = useMemo(() => tokens ?? [], [tokens]);
  const canSign = activeAccount ? signerInfo(activeAccount).canSign : false;
  const walletEmpty =
    balancesReady &&
    btcBalance === 0 &&
    btcPending === 0 &&
    archLamports === 0 &&
    tokens !== null &&
    tokens.length === 0 &&
    !showTokensError;
  const btcAddresses = activeAccount
    ? resolveAccountAddresses(activeAccount, state.network)
    : { records: [], identity: null };

  // The swap engine has its own NetworkConfig (token mints, program ids,
  // PropAMM deployment metadata). It needs the same network-id mapping
  // the Swap page uses, and the same `configureEngine` lifecycle, so we
  // re-apply on every state change here too. Cheap (module-state write)
  // and makes the engine usable across pages without per-route bootstrap.
  useEffect(() => {
    configureSwapEngineFromAppState(state);
  }, [state]);

  const btcTotal = btcBalance === null ? null : btcBalance + btcPending;
  const btcUsdValue = btcTotal === null ? null : formatBtcUsd(btcTotal, btcUsd);
  const archText = archLamports === null ? null : rawTokenAmountToInput(String(archLamports), 9);

  const openToken = (tk: TokenBalance, rowEl?: HTMLElement | null) => {
    const to = `/tokens/${encodeURIComponent(tk.mint)}`;
    rowEl
      ?.closest(".holdings")
      ?.querySelectorAll("[data-vt-token-icon], [data-vt-token-name]")
      .forEach((node) => {
        node.removeAttribute("data-vt-token-icon");
        node.removeAttribute("data-vt-token-name");
      });
    rowEl?.querySelector(".asset-icon")?.setAttribute("data-vt-token-icon", "active");
    rowEl?.querySelector(".token-name-text")?.setAttribute("data-vt-token-name", "active");
    setActiveTokenMorphMint(tk.mint);
    void import("../TokenDetail/TokenDetail").then(() => {
      runViewTransition(
        () => navigate(to, { state: { tokenPreview: { ...tk, tokenAccount: "" } } }),
        { type: "token", from: "/dashboard", to },
      );
    });
  };

  const watchOnlyTitle = canSign ? undefined : "Watch-only wallet";
  const allTokens = tokens ?? [];

  const tokenList = (
    <div className="holdings">
      {balancesReady ? (
        <div className="asset-row clickable" {...rowButtonProps(() => setOpenAsset("arch"))}>
          <AssetIcon asset="arch" />
          <div className="asset-info">
            <div className="asset-name">Arch</div>
            <div className="asset-sub">ARCH</div>
          </div>
          {archText === null ? (
            <div className="asset-balance is-unavailable">Unavailable</div>
          ) : (
            <div className="asset-balance" title={`${archText} ARCH`}>{formatAmountText(archText, 6)}</div>
          )}
        </div>
      ) : (
        <SkeletonRow />
      )}

      {tokensLoaded && tokens !== null ? (
        allTokens.slice(0, inlineTokenCap).map((tk) => {
          const usd = tokenUsdValue(
            tk.balance,
            tk.decimals,
            usdPerUnitForMint(tk.mint, state.network, prices),
          );
          const isMorphActive = getActiveTokenMorphMint() === tk.mint;
          return (
            <div className="asset-row clickable" key={tk.mint} {...rowButtonProps((rowEl) => openToken(tk, rowEl))}>
              <TokenIcon
                image={tk.image}
                symbol={tk.symbol}
                wrapperClassName="asset-icon"
                vtTokenIconActive={isMorphActive}
              />
              <div className="asset-info">
                <div className="asset-name">
                  <span className="token-name-text" data-vt-token-name={isMorphActive ? "active" : undefined}>
                    {tk.name}
                  </span>
                </div>
                <div className="asset-sub">{tk.symbol}</div>
              </div>
              <div className="asset-balance-group">
                <div className="asset-balance" title={`${tk.uiAmount} ${tk.symbol}`}>{formatAmountText(tk.uiAmount)}</div>
                {usd != null && <div className="asset-balance-usd">{formatUsd(usd)}</div>}
              </div>
            </div>
          );
        })
      ) : showTokensError ? (
        <SectionError message="Couldn't load tokens" onRetry={retryLoad} />
      ) : (
        <SkeletonRow />
      )}

      {balancesReady ? (
        <div className="asset-row clickable" {...rowButtonProps(() => setOpenAsset("btc"))}>
          <AssetIcon asset="btc" />
          <div className="asset-info">
            <div className="asset-name">Bitcoin</div>
            <div className="asset-sub">
              {btcPending !== 0 ? (
                <span className="asset-pending">
                  {btcPending > 0 ? "+" : ""}{formatAmountText(formatBtcAmount(btcPending))} pending
                </span>
              ) : "BTC"}
            </div>
          </div>
          <div className="asset-balance-group">
            {btcTotal === null ? (
              <div className="asset-balance is-unavailable">Unavailable</div>
            ) : (
              <div className="asset-balance" title={formatBtc(btcTotal)}>{formatAmountText(formatBtcAmount(btcTotal))}</div>
            )}
            {btcUsdValue && <div className="asset-balance-usd">{btcUsdValue}</div>}
          </div>
        </div>
      ) : (
        <SkeletonRow />
      )}

      {/* Runes: Bitcoin-native fungible tokens, absent for most wallets. */}
      {runes?.map((r) => (
        <div
          className="asset-row clickable"
          key={r.rune_id}
          {...rowButtonProps(() => navigate(`/rune/${encodeURIComponent(r.rune_id)}`))}
        >
          <span className="token-icon asset-icon rune" aria-hidden="true">
            {r.symbol && r.symbol.trim().length > 0 ? r.symbol : "\u00A4"}
          </span>
          <div className="asset-info">
            <div className="asset-name">{r.spaced_name}</div>
            <div className="asset-sub">Rune</div>
          </div>
          <div className="asset-balance" title={labelForRune(r)}>
            {formatRuneAmount(r.amount, r.divisibility, { maxFractionDigits: 8 })}
          </div>
        </div>
      ))}

      {allTokens.length > inlineTokenCap && (
        <button type="button" className="row-link" onClick={() => navigate("/tokens")}>
          All {allTokens.length} tokens
          <Chevron />
        </button>
      )}
    </div>
  );

  return (
    <>
      {balancesReady ? (
        <PortfolioHero
          prices={prices}
          snapshot={{
            network: state.network,
            btcSats: btcTotal,
            btcPartial: Object.values(btcByAddress).some((s) => s === null),
            archLamports,
            tokenCount: tokens === null ? null : tokens.length,
            tokensUnavailable: showTokensError,
          }}
          hidden={hidden}
          onToggle={toggleBalances}
          tokens={heroTokens}
          refreshing={refreshing}
          onRefresh={handleRefresh}
        />
      ) : (
        <SkeletonHero />
      )}

      <div className="dashboard-shell" data-private={hidden}>
        {balancesReady && (
          <div className="action-bar">
            <button className="action-btn" onClick={() => navigate("/send")} disabled={!canSign} title={watchOnlyTitle}>
              <ActionIcon>M5 19 19 5M7 5h12v12</ActionIcon>
              Send
            </button>
            <button className="action-btn" onClick={() => navigate("/receive")}>
              <ActionIcon>M19 5 5 19M17 19H5V7</ActionIcon>
              Receive
            </button>
            <button className="action-btn" onClick={() => navigate("/swap")} disabled={!canSign} title={watchOnlyTitle}>
              <ActionIcon>M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4</ActionIcon>
              Swap
            </button>
            {isTestnet ? (
              <button
                className="action-btn"
                onClick={handleAirdrop}
                disabled={airdropLoading || !archAddress}
                aria-label={airdropLoading ? "Requesting test ARCH…" : "Get test ARCH"}
              >
                <ActionIcon>M12 3s6.5 7 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 10 12 3 12 3Z</ActionIcon>
                {airdropLoading ? "Requesting…" : "Test ARCH"}
              </button>
            ) : (
              <button
                className="action-btn"
                onClick={() => navigate("/prime/fund")}
                disabled={!canSign}
                title={canSign ? "Move funds into Arch Prime" : watchOnlyTitle}
              >
                <ActionIcon>M3.5 16.5L9 11l4 3.5 7.5-8M16.5 6.5h4v4</ActionIcon>
                Fund Prime
              </button>
            )}
          </div>
        )}

        {error && <ErrorBanner message={error} />}
        {busySeconds !== null && (
          <div className="warning-banner">
            {busySeconds > 0 ? `Busy right now. Retrying in ${busySeconds}s…` : "Busy right now. Retrying…"}
          </div>
        )}
        {activeAccount && <AddressGapNotice account={activeAccount} network={state.network} />}
        {activeAccount && <LegacyAddressNotice account={activeAccount} network={state.network} />}

        {walletEmpty && (
          <button type="button" className="dashboard-empty-guide" onClick={() => navigate("/receive")}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM14 13v4h3m4-4v4m-8 4h3m3-1h3" />
            </svg>
            <span>
              <strong>Add funds to get started</strong>
              {isTestnet ? "Receive test ARCH or test BTC" : "Receive ARCH or Bitcoin"}
            </span>
            <Chevron />
          </button>
        )}

        {/* One column in the popup; assets beside activity in a wide side panel (>= 880px). */}
        <div className="dashboard-grid">
          <div className="dashboard-assets-col">
            {/* Open positions come first. Without any, Prime is a link below the assets. */}
            {primeActive && <PrimeSummaryCard portfolio={prime} />}

            <section className="section">
              <AssetTabs
                label="Assets"
                panelId="home-assets"
                options={[{ id: "tokens", label: "Tokens" }, { id: "collectibles", label: "Collectibles" }]}
                value={tab}
                onSelect={setTab}
              />
              <div id="home-assets" role="tabpanel" aria-labelledby={`home-assets-${tab}`}>
                {tab === "tokens" ? tokenList : (
                  <Suspense fallback={<div className="spinner-center"><div className="spinner" /></div>}>
                    <Collectibles embedded />
                  </Suspense>
                )}
              </div>
            </section>

            {!primeActive && tab === "tokens" && <PrimeSummaryCard portfolio={prime} />}
          </div>

          <section className="section">
            <div className="section-head">
              <h2>Recent activity</h2>
              <button type="button" className="link-btn" onClick={() => navigate("/history")}>
                See all
              </button>
            </div>
            {txsLoaded && recentTxs !== null ? (
              recentTxs.length > 0 ? (
                recentTxs.map((tx) => (
                  <ActivityRow key={`${tx.type}-${tx.txid}`} tx={tx} btcUsd={btcUsd} />
                ))
              ) : (
                <div className="section-empty">Your activity will show up here.</div>
              )
            ) : showTxsError ? (
              <SectionError message="Couldn't load recent activity" onRetry={retryLoad} />
            ) : (
              <>
                <SkeletonRow />
                <SkeletonRow />
                <SkeletonRow />
              </>
            )}
          </section>
        </div>
      </div>

      {openAsset === "arch" && (
        <NativeAssetSheet
          asset="arch"
          balance={hidden ? "••••••" : archText === null ? "Unavailable" : `${formatAmountText(archText, 9)} ARCH`}
          usd={null}
          canSign={canSign}
          onClose={() => setOpenAsset(null)}
        >
          <div className="btc-breakdown-row">
            <span className="btc-breakdown-label">Network</span>
            <span className="btc-breakdown-value">{isTestnet ? "Arch Testnet" : "Arch Mainnet"}</span>
          </div>
          <div className="btc-breakdown-row">
            <span className="btc-breakdown-label">Used for</span>
            <span className="btc-breakdown-value">Network fees on Arch</span>
          </div>
        </NativeAssetSheet>
      )}
      {openAsset === "btc" && (
        <NativeAssetSheet
          asset="btc"
          balance={hidden ? "••••••" : btcTotal === null ? "Unavailable" : `${formatAmountText(formatBtcAmount(btcTotal))} BTC`}
          usd={hidden ? null : btcUsdValue}
          canSign={canSign}
          onClose={() => setOpenAsset(null)}
        >
          <div className="btc-breakdown-row">
            <span className="btc-breakdown-label">Network</span>
            <span className="btc-breakdown-value">{isTestnet ? "Bitcoin Testnet4" : "Bitcoin Mainnet"}</span>
          </div>
          {!hidden && activeAccount && (
            <BtcAddressBreakdown
              records={btcAddresses.records}
              byAddress={btcByAddress}
              identity={btcAddresses.identity}
              signerLabel={signerInfo(activeAccount).label}
            />
          )}
          {!hidden && btcPending !== 0 && (
            <>
              <div className="btc-breakdown-row">
                <span className="btc-breakdown-label">Confirmed</span>
                <span className="btc-breakdown-value">{formatBtcAmount(btcBalance ?? 0)}</span>
              </div>
              <div className="btc-breakdown-row">
                <span className="btc-breakdown-label">Pending</span>
                <span className={`btc-breakdown-value is-pending ${btcPending > 0 ? "incoming" : "outgoing"}`}>
                  {btcPending > 0 ? "+" : ""}{formatBtcAmount(btcPending)}
                </span>
              </div>
            </>
          )}
          {!hidden && btcProtected > 0 && (
            <>
              <div className="btc-breakdown-row">
                <span className="btc-breakdown-label">Locked in inscriptions/runes</span>
                <span className="btc-breakdown-value">{formatBtcAmount(btcProtected)}</span>
              </div>
              <div className="btc-breakdown-note">
                Bitcoin that carries an inscription or a rune is kept out of BTC sends so you can't spend it by accident.
              </div>
            </>
          )}
        </NativeAssetSheet>
      )}
    </>
  );
}
