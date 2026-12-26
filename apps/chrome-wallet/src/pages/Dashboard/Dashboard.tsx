import { useState, useEffect, useCallback, useMemo, useRef, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { useBtcUsdPrice } from "../../hooks/useBtcUsdPrice";
import { useWideMode } from "../../hooks/useWideMode";
import { useRetryCountdown } from "../../hooks/useRetryCountdown";
import {
  getIndexer,
  isIndexerAuthError,
  isIndexerNotFoundError,
  isIndexerRateLimitError,
  type BtcAddressRuneBalance,
  type BtcInscriptionSummary,
  type IndexerClient
} from "../../utils/indexer";
import { formatRuneAmount, labelForRune } from "../../utils/runes-format";
import { InscriptionThumb } from "../../components/InscriptionThumb";
import { fetchWalletOverview } from "../../utils/wallet-overview";
import { fetchBtcHoldings, type AddressSats } from "../../utils/btc-holdings";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { rememberShownError } from "../../utils/hub-error";
import { hubRetryAfterMs } from "../../utils/hub-rate-limit";
import { deriveArchAccountAddress } from "../../utils/sdk";
import { formatBtc, formatBtcAmount, formatArchAmount, timestampToMs, formatBtcUsd, formatUsd } from "../../utils/format";
import { tokenUsdValue, usdPerUnitForMint } from "../../utils/token-usd";
import { enrichIndexerTokens, type EnrichedToken } from "../../utils/enrich-token";
import { resolveBtcTxTimestampMs } from "../../utils/btc-timestamps";
import { txHasRunestone } from "../../utils/btc-tx-classify";
import { summarizeArchTx, type ArchTxSummary } from "../../utils/arch-tx-summary";
import { normalizeArchStatus } from "../../utils/tx-status";
import {
  configureSwapEngineFromAppState,
} from "../../utils/swap-engine";
import { isAnsEnabledForNetwork, openAnsManager } from "../../utils/name-service";
import ArchIcon from "../../components/ArchIcon";
import PortfolioHero from "../../components/PortfolioHero";
import { AddressGapNotice } from "../../components/AddressGapNotice";
import { LegacyAddressNotice } from "../../components/LegacyAddressNotice";
import { signerInfo } from "../../wallets/capabilities";
import { BtcAddressBreakdown } from "./BtcAddressBreakdown";
import { TokenIcon } from "../../components/TokenIcon";
import { ActivityRow, type ActivityRowTx } from "../../components/ActivityRow";
import ErrorBanner from "../../components/ErrorBanner";
import { usePointerGlow } from "../../components/motion/usePointerGlow";
import {
  getActiveTokenMorphMint,
  runViewTransition,
  setActiveTokenMorphMint,
} from "../../components/motion/viewTransition";
import PrimeSummaryCard from "../../prime/PrimeSummaryCard";
import { createFetchSequence } from "../../utils/fetch-sequence";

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
    <div
      className="asset-row"
      role="alert"
      style={{ justifyContent: "space-between", color: "var(--text-muted)", fontSize: 12 }}
    >
      <span>{message}</span>
      <button type="button" className="btn btn-sm btn-secondary" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function SkeletonBalance() {
  return (
    <div className="balance-hero">
      <div className="skeleton skeleton-balance" />
      <div className="skeleton skeleton-balance-label" />
    </div>
  );
}

function SkeletonActions() {
  return (
    <div className="action-bar">
      {[1, 2, 3].map((i) => (
        <div key={i} className="skeleton skeleton-action" />
      ))}
    </div>
  );
}

function SkeletonAssetRow() {
  return (
    <div className="asset-row">
      <div className="skeleton skeleton-icon" />
      <div className="asset-info">
        <div className="skeleton skeleton-text" style={{ width: "50%" }} />
        <div className="skeleton skeleton-text-sm" style={{ width: "30%" }} />
      </div>
      <div className="skeleton skeleton-text" style={{ width: 60, marginLeft: "auto" }} />
    </div>
  );
}

function SkeletonTxRow() {
  return (
    <div className="tx-row">
      <div className="skeleton" style={{ width: 28, height: 28, borderRadius: "50%", flexShrink: 0 }} />
      <div className="tx-info">
        <div className="skeleton skeleton-text" style={{ width: "60%" }} />
        <div className="skeleton skeleton-text-sm" style={{ width: "40%" }} />
      </div>
      <div className="skeleton" style={{ width: 56, height: 18, borderRadius: 10 }} />
    </div>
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
  const { price: btcUsd } = useBtcUsdPrice();
  // Matches the 880px breakpoint that flips the dashboard into a
  // two-column grid (`html[data-layout="fluid"] .dashboard-grid`).
  // Above that width Portfolio sits beside Recent Activity, so the
  // section has room to surface more APL tokens inline before the
  // "+N more tokens" link kicks in. Below it we stay compact so the
  // popup (400px fixed) and narrow side panels don't grow a long
  // Portfolio column that pushes Recent Activity off-screen.
  const wideLayout = useWideMode(880);
  const inlineTokenCap = wideLayout ? 6 : 2;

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
  // Inscriptions held at the active BTC address. First page only
  // (server caps at 100); the dashboard card shows the first 6.
  const [inscriptions, setInscriptions] = useState<BtcInscriptionSummary[] | null>(null);
  // The indexer client used to fetch thumbnails. Stable reference
  // across renders so the InscriptionThumb effect doesn't refire
  // every time the dashboard re-renders for unrelated state.
  const [thumbIndexer, setThumbIndexer] = useState<IndexerClient | null>(null);
  const [archLamports, setArchLamports] = useState<number | null>(null);
  const [archAddress, setArchAddress] = useState<string>("");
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

  const pointerGlow = usePointerGlow();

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
      setInscriptions([]);
      setArchLamports(0);
      setTokens([]);
      setRecentTxs([]);
      setTokensError(false);
      setTxsError(false);
      markDashboardLoaded();
      return;
    }
    const inputAddr = activeAccount.btcAddress;
    const archAddr =
      activeAccount.archAddress ||
      (activeAccount.publicKeyHex ? deriveArchAccountAddress(activeAccount.publicKeyHex) : "");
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
      setInscriptions(null);
      setRecentTxs(null);
      setArchAddress("");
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
      // Inscriptions and runes live at the ordinals address.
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
      const archAddr = activeAccount.archAddress ?? overview?.archAccountAddress ?? "";
      if (!btcUnknown) {
        setBtcBalance(holdings.confirmed);
        setBtcPending(holdings.pending);
        setBtcProtected(holdings.protected);
        setBtcByAddress(holdings.byAddress);
      }
      if (!archUnknown) setArchLamports(lamports);
      setArchAddress(archAddr);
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

      // Fetch the first page of inscriptions held at this address.
      // Same best-effort pattern: silent fallback to empty on error,
      // the next refresh retries. We stash the indexer instance
      // alongside the data so InscriptionThumb has a stable
      // reference for its content-fetch effect.
      setThumbIndexer(indexer);
      if (ordinalsAddress) {
        indexer
          .getBtcAddressInscriptions(ordinalsAddress)
          .then((r) => {
            if (isCurrent()) setInscriptions(Array.isArray(r?.inscriptions) ? r.inscriptions : []);
          })
          .catch(() => {
            if (isCurrent()) setInscriptions((prev) => prev ?? []);
          });
      } else {
        setInscriptions([]);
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
    activeAccount?.archAddress,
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
  const ansEnabled = isAnsEnabledForNetwork(state.network);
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
    (archLamports ?? 0) === 0 &&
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
  return (
    <>
      {/* Balance hero -- bleeds edge-to-edge of the main column in wide
          side panel mode. Lives outside .dashboard-shell so it isn't
          constrained by the inner max-width. */}
      {balancesReady ? (
        <PortfolioHero
          snapshot={{
            network: state.network,
            btcSats: btcBalance === null ? null : btcBalance + btcPending,
            btcPartial: Object.values(btcByAddress).some((s) => s === null),
            archLamports,
            tokenCount: tokens === null ? null : tokens.length,
            tokensUnavailable: showTokensError,
          }}
          tokens={heroTokens}
          refreshing={refreshing}
          onRefresh={handleRefresh}
        />
      ) : (
        <SkeletonBalance />
      )}

      <div className="dashboard-shell">
      {error && <ErrorBanner message={error} />}
      {busySeconds !== null && (
        <div className="warning-banner">
          {busySeconds > 0 ? `Busy right now. Retrying in ${busySeconds}s…` : "Busy right now. Retrying…"}
        </div>
      )}
      {activeAccount && <AddressGapNotice account={activeAccount} network={state.network} />}
      {activeAccount && <LegacyAddressNotice account={activeAccount} network={state.network} />}

      {walletEmpty && (
        <div className="card dashboard-empty-guide">
          <div className="empty-state-title">Add Bitcoin to get started</div>
          <p className="empty-state-sub">Receive Bitcoin to this wallet, then your balance will show up here.</p>
          <button type="button" className="btn btn-primary btn-full" onClick={() => navigate("/receive")}>
            Receive
          </button>
        </div>
      )}

      {balancesReady ? (
        <>
          <div className="action-bar">
            <button className="action-btn" onClick={() => navigate("/send")} disabled={!canSign} title={canSign ? undefined : "Watch-only wallet"} {...pointerGlow}>
              <span className="action-btn-icon">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 2L11 13" /><path d="M22 2L15 22l-4-9-9-4 20-7z" />
                </svg>
              </span>
              Send
            </button>
            <button className="action-btn action-btn-primary" onClick={() => navigate("/receive")} {...pointerGlow}>
              <span className="action-btn-icon">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3v13" /><path d="M5 12l7 7 7-7" /><path d="M3 21h18" />
                </svg>
              </span>
              Receive
            </button>
            <button className="action-btn" onClick={() => navigate("/swap")} disabled={!canSign} title={canSign ? undefined : "Watch-only wallet"} {...pointerGlow}>
              <span className="action-btn-icon">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M7 4v16" /><path d="M3 8l4-4 4 4" /><path d="M17 20V4" /><path d="M21 16l-4 4-4-4" />
                </svg>
              </span>
              Swap
            </button>
          </div>
          <div className="dashboard-links">
            {isTestnet && (
              <button className="link-btn" onClick={handleAirdrop} disabled={airdropLoading || !archAddress}>
                {airdropLoading ? "Requesting test ARCH…" : "Get test ARCH"}
              </button>
            )}
            {ansEnabled && (
              <button className="link-btn" onClick={() => void openAnsManager("explore")}>
                .arch names
              </button>
            )}
            <button className="link-btn" onClick={() => navigate("/tokens")}>
              All tokens
            </button>
          </div>
        </>
      ) : (
        <SkeletonActions />
      )}

      {/* Portfolio + Recent Activity. The grid wrapper collapses to a
          single column on narrow viewports and splits side-by-side on
          wide side panels (>= 880px). */}
      <div className="dashboard-grid">
      <div className="dashboard-assets-col">

      <PrimeSummaryCard />

      {/* Unified holdings list. BTC -> Arch -> APL tokens -> runes ->
          Collectibles, all rendered as uniform rows inside a single
          card so the dashboard reads as one continuous holdings
          surface instead of a stack of per-asset-class boxes. Runes
          and Collectibles rows are omitted entirely when empty. */}
      <div className="section">
        <div className="section-title">Assets</div>
        <div className="card holdings">
          {/* Bitcoin -- the hero asset. Always shown, even for a
              brand-new BTC-only wallet. Carries the optional
              pending/locked breakdown. */}
          {balancesReady ? (
            <div className={`asset-row btc-row ${btcPending !== 0 ? "has-pending" : ""}`}>
              <div className="btc-row-head">
                <div className="asset-icon btc">₿</div>
                <div className="asset-info">
                  <div className="asset-name">Bitcoin</div>
                  <div className="asset-sub">BTC</div>
                </div>
                <div className="asset-balance-group">
                  {btcBalance === null ? (
                    <div className="asset-balance is-unavailable">Unavailable</div>
                  ) : (
                    <>
                      <div className="asset-balance">{formatBtcAmount(btcBalance + btcPending)}</div>
                      {formatBtcUsd(btcBalance + btcPending, btcUsd) && (
                        <div className="asset-balance-usd">
                          {formatBtcUsd(btcBalance + btcPending, btcUsd)}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
              {(btcPending !== 0 || btcProtected > 0 || btcAddresses.records.length > 1) && (
                <div className="btc-breakdown">
                  {activeAccount && (
                    <BtcAddressBreakdown
                      records={btcAddresses.records}
                      byAddress={btcByAddress}
                      identity={btcAddresses.identity}
                      signerLabel={signerInfo(activeAccount).label}
                    />
                  )}
                  {btcPending !== 0 && (
                    <>
                      <div className="btc-breakdown-row">
                        <span className="btc-breakdown-label">Confirmed</span>
                        <span className="btc-breakdown-value">{formatBtcAmount(btcBalance ?? 0)}</span>
                      </div>
                      <div className="btc-breakdown-row">
                        <span className="btc-breakdown-label">Pending</span>
                        <span className={`btc-breakdown-value is-pending ${btcPending > 0 ? "incoming" : "outgoing"}`}>
                          {btcPending > 0 ? "+" : ""}{(btcPending / 1e8).toFixed(8)}
                        </span>
                      </div>
                    </>
                  )}
                  {btcProtected > 0 && (
                    <div
                      className="btc-breakdown-row is-locked"
                      title="Locked in Ordinal inscriptions and/or Rune balances. These outputs are excluded from BTC sends to prevent accidental loss."
                    >
                      <span className="btc-breakdown-label">Locked in inscriptions/runes</span>
                      <span className="btc-breakdown-value">{formatBtcAmount(btcProtected)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <SkeletonAssetRow />
          )}

          {/* Arch */}
          {balancesReady ? (
            <div className="asset-row">
              <div className="asset-icon arch"><ArchIcon size={18} /></div>
              <div className="asset-info">
                <div className="asset-name">Arch</div>
                <div className="asset-sub">ARCH</div>
              </div>
              {archUnavailable ? (
                <div className="asset-balance is-unavailable">Unavailable</div>
              ) : (
                <div className="asset-balance">{formatArchAmount(archLamports ?? 0)}</div>
              )}
            </div>
          ) : (
            <SkeletonAssetRow />
          )}

          {/* APL tokens (capped inline; overflow folds into a
              "+N more tokens" row that deep-links to the token list). */}
          {tokensLoaded && tokens !== null
            ? (() => {
                const allTokens = tokens ?? [];
                const visible = allTokens.slice(0, inlineTokenCap);
                const hiddenCount = allTokens.length - visible.length;
                return (
                  <>
                    {visible.map((tk) => {
                      const usd = tokenUsdValue(
                        tk.balance,
                        tk.decimals,
                        usdPerUnitForMint(tk.mint, state.network, btcUsd),
                      );
                      const isMorphActive = getActiveTokenMorphMint() === tk.mint;
                      return (
                        <div
                          className="asset-row clickable"
                          key={tk.mint}
                          {...rowButtonProps((rowEl) => {
                            const to = `/tokens/${encodeURIComponent(tk.mint)}`;
                            rowEl
                              ?.closest(".card")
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
                          })}
                        >
                          <TokenIcon
                            image={tk.image}
                            symbol={tk.symbol}
                            size={28}
                            wrapperClassName="asset-icon apl"
                            vtTokenIconActive={isMorphActive}
                          />
                          <div className="asset-info">
                            <div className="asset-name">
                              <span
                                className="token-name-text"
                                data-vt-token-name={isMorphActive ? "active" : undefined}
                              >
                                {tk.name}
                              </span>
                            </div>
                            <div className="asset-sub">{tk.symbol}</div>
                          </div>
                          <div className="asset-balance-group">
                            <div className="asset-balance" title={`${tk.uiAmount} ${tk.symbol}`}>{tk.uiAmount}</div>
                            {usd != null && (
                              <div className="asset-balance-usd">{formatUsd(usd)}</div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {hiddenCount > 0 && (
                      <div className="token-more-row" {...rowButtonProps(() => navigate("/tokens"))}>
                        <div className="asset-icon apl">
                          <ArchIcon size={24} color="var(--color-usd)" />
                        </div>
                        <div className="token-more-label">
                          + {hiddenCount} more token{hiddenCount !== 1 ? "s" : ""}
                        </div>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      </div>
                    )}
                  </>
                );
              })()
            : showTokensError
              ? <SectionError message="Couldn't load tokens" onRetry={retryLoad} />
              : <SkeletonAssetRow />
          }

          {/* Runes -- Bitcoin-native fungible tokens. Each row
              deep-links into the rune send flow. Omitted for the
              common BTC-only wallet. */}
          {runes && runes.length > 0 &&
            runes.map((r) => (
              <div
                className="asset-row clickable"
                key={r.rune_id}
                {...rowButtonProps(() => navigate(`/rune/${encodeURIComponent(r.rune_id)}`))}
                title={`View ${r.spaced_name}`}
              >
                <div className="asset-icon rune">
                  {r.symbol && r.symbol.trim().length > 0 ? r.symbol : "\u00A4"}
                </div>
                <div className="asset-info">
                  <div className="asset-name">{r.spaced_name}</div>
                  <div className="asset-sub">Rune</div>
                </div>
                <div className="asset-balance" title={labelForRune(r)}>
                  {formatRuneAmount(r.amount, r.divisibility, { maxFractionDigits: 8 })}
                </div>
              </div>
            ))}

          {/* Collectibles -- single row summarizing inscriptions, with
              a thumbnail preview that taps through to the gallery.
              Omitted when the address holds no inscriptions. */}
          {thumbIndexer && inscriptions && inscriptions.length > 0 && (
            <div
              className="asset-row clickable collectibles-row"
              {...rowButtonProps(() => navigate("/collectibles"))}
              title="View all collectibles"
            >
              <div className="asset-icon collectibles">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </div>
              <div className="asset-info">
                <div className="asset-name">Collectibles</div>
                <div className="asset-sub">
                  {inscriptions.length === 1
                    ? "1 inscription"
                    : `${inscriptions.length} inscriptions`}
                </div>
              </div>
              <div className="inscription-gallery-thumbs">
                {inscriptions.slice(0, 3).map((insc) => (
                  <InscriptionThumb
                    key={insc.id}
                    indexer={thumbIndexer}
                    summary={insc}
                    size={36}
                  />
                ))}
                {inscriptions.length > 3 && (
                  <div
                    className="inscription-gallery-more"
                    title={`+${inscriptions.length - 3} more inscriptions`}
                  >
                    +{inscriptions.length - 3}
                  </div>
                )}
              </div>
              <svg
                className="inscription-gallery-chevron"
                width="16" height="16" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </div>
          )}
        </div>
      </div>

      </div>

      {/* Recent activity -- progressive loading */}
      <div className="section">
        <div className="card-header">
          <div className="section-title">Recent Activity</div>
          <button className="btn btn-sm btn-secondary" onClick={() => navigate("/history")}>
            View all
          </button>
        </div>
        <div className="card">
          {txsLoaded && recentTxs !== null ? (
            recentTxs.length > 0 ? (
              recentTxs!.map((tx) => (
                <ActivityRow
                  key={`${tx.type}-${tx.txid}`}
                  tx={tx}
                  variant="activity"
                  btcUsd={btcUsd}
                />
              ))
            ) : (
              <div style={{ padding: 12, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                Your activity will show up here.
              </div>
            )
          ) : showTxsError ? (
            <SectionError message="Couldn't load recent activity" onRetry={retryLoad} />
          ) : (
            <>
              <SkeletonTxRow />
              <SkeletonTxRow />
              <SkeletonTxRow />
            </>
          )}
        </div>
      </div>
      </div>
      </div>
    </>
  );
}

