import EmptyStateArt from "../../components/EmptyStateArt";
import { useState, useEffect, useCallback, useRef } from "react";
import { useWallet } from "../../hooks/useWallet";
import { useBtcUsdPrice } from "../../hooks/useBtcUsdPrice";
import { useRetryCountdown } from "../../hooks/useRetryCountdown";
import { USE_DIRECT_INDEXER } from "../../utils/explorer-config";
import { hubRetryAfterMs } from "../../utils/hub-rate-limit";
import {
  getIndexer,
  isIndexerAuthError,
  isIndexerNotFoundError,
  isIndexerRateLimitError,
} from "../../utils/indexer";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { deriveArchAccountAddress } from "../../utils/sdk";
import { timestampToMs } from "../../utils/format";
import { summarizeArchTx } from "../../utils/arch-tx-summary";
import { enrichIndexerTokens, type EnrichedToken } from "../../utils/enrich-token";
import { normalizeArchStatus } from "../../utils/tx-status";
import SegmentedControl from "../../components/SegmentedControl";
import { ActivityRow, type ActivityRowTx } from "../../components/ActivityRow";
import { loadBtcHistory, loadInscriptionContext, loadRuneContext, type TxItem } from "./btc-history";

type Tab = "all" | "arch" | "btc";
type TxKind = ActivityRowTx["type"];

function isAplTransaction(tx: any): boolean {
  if (Array.isArray(tx.token_mints) && tx.token_mints.length > 0) return true;
  if (tx.token_transfer) return true;
  return false;
}

/** Retry delay for a rate limit that carries none, e.g. an upstream indexer throttle. */
const RATE_LIMIT_RETRY_FALLBACK_MS = 30_000;

type FetchBanner =
  | { kind: "none" }
  | { kind: "rate-limit"; chain: "btc" | "arch"; retryAt: number }
  | { kind: "auth"; chain: "btc" | "arch" }
  | { kind: "other"; chain: "btc" | "arch"; message: string };

/** Keep recent days distinct. Older rows show their date under a month heading. */
function groupActivity(items: TxItem[]) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const groups = new Map<string, { label: string; timeOnly: boolean; items: TxItem[] }>();
  const heading = (tx: TxItem) => {
    if (tx.status === "pending" || tx.status === "unconfirmed") return "Pending";
    const ms = timestampToMs(tx.timestamp);
    if (ms === null) return "Date unavailable";
    const date = new Date(ms);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  };
  for (const tx of items) {
    const label = heading(tx);
    const group = groups.get(label);
    if (group) group.items.push(tx);
    else groups.set(label, { label, timeOnly: label === "Today" || label === "Yesterday", items: [tx] });
  }
  return [...groups.values()];
}

export default function History() {
  const { activeAccount, state } = useWallet();
  const { price: btcUsd } = useBtcUsdPrice();
  const [tab, setTab] = useState<Tab>("all");
  const [transactions, setTransactions] = useState<TxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [archPage, setArchPage] = useState(1);
  const [hasMoreArch, setHasMoreArch] = useState(false);
  // Captured indexer error so we can render an inline banner rather
  // than the misleading "No transactions yet" empty state when the
  // fetch actually failed.
  const [banner, setBanner] = useState<FetchBanner>({ kind: "none" });

  const isTestnet = state.network === "testnet4";
  const archExplorer = isTestnet ? "https://explorer.arch.network/testnet/tx/" : "https://explorer.arch.network/tx/";
  const btcExplorer = isTestnet ? "https://mempool.space/testnet4/tx/" : "https://mempool.space/tx/";
  // A relink can add addresses without changing any other account field.
  const btcAddressKey = activeAccount
    ? resolveAccountAddresses(activeAccount, state.network).all.join(",")
    : "";
  // Everything that decides whose history this is. Rows loaded under one
  // key must never be shown under another.
  const identityKey = [
    activeAccount?.id,
    activeAccount?.archAddress,
    activeAccount?.publicKeyHex,
    activeAccount?.btcAddress,
    btcAddressKey,
    state.network,
  ].join("|");

  // Switching account or network: drop what the previous one loaded in the
  // same render, so its rows are never painted under the new selection.
  const [shownIdentity, setShownIdentity] = useState(identityKey);
  if (shownIdentity !== identityKey) {
    setShownIdentity(identityKey);
    setTransactions([]);
    setArchPage(1);
    setHasMoreArch(false);
    setBanner({ kind: "none" });
    setLoading(true);
  }

  // Each fetch takes a number and only the newest may commit, so a slow
  // response cannot overwrite the result of a later request.
  const latestFetch = useRef(0);
  // Rows from the paged Arch feed, by page, so "Load more" adds to the list
  // instead of replacing the pages before it.
  const archFeed = useRef({ identity: identityKey, pages: new Map<number, TxItem[]>() });

  const fetchTransactions = useCallback(async () => {
    const fetchId = ++latestFetch.current;
    const isCurrent = () => latestFetch.current === fetchId;
    if (!activeAccount) return;
    setLoading(true);
    setBanner({ kind: "none" });
    try {
      const indexer = await getIndexer();
      if (!isCurrent()) return;
      const items: TxItem[] = [];
      // This fetch's page of the Arch feed, or null when it failed.
      let archPageItems: TxItem[] | null = null;
      // Track per-chain errors so we can decide on a single banner
      // at the end. We don't bail on the first failure: an Arch
      // outage shouldn't hide the user's BTC history, and vice
      // versa.
      let archError: unknown = null;
      let btcError: unknown = null;
      // archAddress may be empty for legacy accounts -- derive from pubkey
      // if needed. Falling back to btcAddress would just query a nonexistent
      // Arch account and silently return empty.
      const archAddr = activeAccount.archAddress
        || (activeAccount.publicKeyHex ? deriveArchAccountAddress(activeAccount.publicKeyHex) : "");
      const btcAddresses = resolveAccountAddresses(activeAccount, state.network);

      if (!archAddr) {
        console.warn("[History] No arch address resolved for active account; skipping Arch tx fetch.");
      }

      const tokenTxIds = new Set<string>();
      // We also keep the user's ATA addresses so the per-tx classifier
      // can recognize CPI'd token movements into / out of them. The
      // tree endpoint emits source/destination as ATA addresses (not
      // the user's archAddress), so without this set we'd miss the
      // incoming leg of a swap entirely.
      const tokenAccounts: string[] = [];
      // Inbound APL transfers are recorded against the destination token
      // account (ATA); the recipient's archAddress is not a participant, so
      // those transfers never appear in the archAddr feed above. Keep the
      // raw per-ATA transactions (deduped by txid) so we can merge them in as
      // their own rows below, mirroring TokenDetail's ATA-based history.
      const ataTxById = new Map<string, any>();
      let tokens: EnrichedToken[] = [];
      try {
        const tokensRes = await indexer.getAccountTokens(archAddr);
        for (const t of tokensRes?.tokens ?? []) {
          const acct = t.token_account_address as string | undefined;
          if (acct) tokenAccounts.push(acct);
        }
        const tokensPromise = enrichIndexerTokens(tokensRes?.tokens ?? [], state.network, indexer)
          .catch((): EnrichedToken[] => []);

        // Prefer v2 (inline chip labels + token_transfer summaries) with the
        // same fallback-to-v1 pattern used for archAddr.
        const tokenTxResults = await Promise.allSettled(
          tokenAccounts.map((acct) =>
            indexer
              .getAccountTransactionsV2(acct, 50)
              .catch((err) => {
                if (isIndexerRateLimitError(err)) throw err;
                return indexer.getAccountTransactions(acct, 50);
              })
          )
        );
        for (const r of tokenTxResults) {
          if (r.status === "fulfilled") {
            for (const tx of (r.value?.transactions ?? [])) {
              const txid = (tx as any)?.txid;
              if (!txid) continue;
              tokenTxIds.add(String(txid));
              if (!ataTxById.has(String(txid))) ataTxById.set(String(txid), tx);
            }
          }
        }
        tokens = await tokensPromise;
      } catch {
        // token enrichment is best-effort
      }
      if (!isCurrent()) return;

      if (archAddr) {
      try {
        // v2 ships chip labels + decoded token_transfer summaries inline so we
        // can derive direction/amount/label without per-tx /instructions calls.
        const archRes = await indexer
          .getAccountTransactionsV2(archAddr, 20, archPage)
          .catch((err) => {
            if (isIndexerRateLimitError(err)) throw err;
            console.warn("[History] v2 transactions failed, falling back to v1:", err?.message);
            return indexer.getAccountTransactions(archAddr, 20, archPage);
          });
        const archTxs = archRes?.transactions ?? [];
        if (archTxs.length === 0 && archPage === 1) {
          console.info("[History] No Arch transactions for", archAddr);
        }
        if (!isCurrent()) return;
        setHasMoreArch(archTxs.length >= 20);

        // Fetch detail + tree per tx in parallel. The tree gives us
        // the full CPI hierarchy (children array) — without it, swaps
        // and other custom-instruction transactions can't be classified
        // as APL token movements and would fall back to the generic
        // "Custom Instruction" label.
        const detailedArchTxs = await Promise.all(
          (archTxs as any[]).map(async (tx) => {
            const [detail, tree] = await Promise.all([
              indexer.getTransactionDetail(tx.txid).catch(() => null),
              indexer.getTransactionTree(tx.txid).catch(() => null),
            ]);
            return {
              merged: { ...tx, ...(detail ?? {}) },
              tree,
            };
          })
        );

        const pageItems: TxItem[] = [];
        for (const { merged: tx, tree } of detailedArchTxs) {
          const isToken = isAplTransaction(tx) || tokenTxIds.has(tx.txid);
          const kind: TxKind = isToken ? "apl" : "arch";
          const status = normalizeArchStatus(tx);
          // Pass the normalized status through so the summarizer's failure
          // detection catches it without re-running the same logic.
          const summary = summarizeArchTx(
            { ...tx, status },
            archAddr,
            { tree, tokenAccounts, tokens },
          );
          pageItems.push({
            txid: tx.txid,
            type: kind,
            direction:
              summary.direction === "in" ? "in"
              : summary.direction === "out" ? "out"
              : summary.direction === "neutral" ? "neutral"
              : "unknown",
            label: summary.label,
            amountLabel: summary.amountLabel,
            timestamp: tx.created_at || "",
            status,
            explorerUrl: `${archExplorer}${tx.txid}`,
          });
        }
        archPageItems = pageItems;
      } catch (e: any) {
        archError = e;
        console.warn("[History] Arch transaction fetch failed:", e?.message);
      }
      }
      if (!isCurrent()) return;

      // Show every page loaded so far. A page that failed to reload keeps
      // the rows it had.
      if (archFeed.current.identity !== identityKey) {
        archFeed.current = { identity: identityKey, pages: new Map() };
      }
      const archPages = archFeed.current.pages;
      if (archPageItems) {
        // A refresh starts a new first page. Discard older pages only once
        // it succeeds, since new transfers can shift every page boundary.
        if (archPage === 1) archPages.clear();
        archPages.set(archPage, archPageItems);
      }
      const feedTxIds = new Set<string>();
      for (const page of [...archPages.keys()].sort((a, b) => a - b)) {
        for (const item of archPages.get(page) ?? []) {
          if (feedTxIds.has(item.txid)) continue;
          feedTxIds.add(item.txid);
          items.push(item);
        }
      }

      // Merge ATA-only transactions as their own rows. Inbound APL transfers
      // land on the destination token account (where the recipient's
      // archAddress is not a participant), so the archAddr feed above never
      // includes them. Skip any txid already added from the archAddr feed (a
      // tx touching both legs must appear once), then classify each remaining
      // ATA tx with the same detail+tree summarizer path used above. These
      // are fetched as a flat recent window (not paged with archPage), so
      // received tokens always surface regardless of the archAddr page.
      if (archAddr && ataTxById.size > 0) {
        const seenTxIds = new Set(items.map((i) => i.txid));
        const ataOnly = [...ataTxById.values()].filter(
          (tx) => tx?.txid && !seenTxIds.has(String(tx.txid))
        );
        try {
          const detailedAtaTxs = await Promise.all(
            ataOnly.map(async (tx) => {
              const [detail, tree] = await Promise.all([
                indexer.getTransactionDetail(tx.txid).catch(() => null),
                indexer.getTransactionTree(tx.txid).catch(() => null),
              ]);
              return { merged: { ...tx, ...(detail ?? {}) }, tree };
            })
          );
          for (const { merged: tx, tree } of detailedAtaTxs) {
            const status = normalizeArchStatus(tx);
            const summary = summarizeArchTx(
              { ...tx, status },
              archAddr,
              { tree, tokenAccounts, tokens },
            );
            items.push({
              txid: tx.txid,
              type: "apl",
              direction:
                summary.direction === "in" ? "in"
                : summary.direction === "out" ? "out"
                : summary.direction === "neutral" ? "neutral"
                : "unknown",
              label: summary.label,
              amountLabel: summary.amountLabel,
              timestamp: tx.created_at || "",
              status,
              explorerUrl: `${archExplorer}${tx.txid}`,
            });
          }
        } catch (e: any) {
          console.warn("[History] ATA transaction merge failed:", e?.message);
        }
      }
      if (!isCurrent()) return;

      // Runes live at the ordinals address; a transfer between the
      // account's own addresses appears under both, so keep the first.
      const [runes, inscriptions] = await Promise.all([
        loadRuneContext(indexer, btcAddresses.ordinals),
        loadInscriptionContext(indexer, btcAddresses.ordinals),
      ]);
      const seenBtcTxids = new Set<string>();
      for (const address of btcAddresses.all) {
        if (!isCurrent()) return;
        try {
          for (const item of await loadBtcHistory(indexer, address, runes, inscriptions, btcExplorer)) {
            if (seenBtcTxids.has(item.txid)) continue;
            seenBtcTxids.add(item.txid);
            items.push(item);
          }
        } catch (e: any) {
          btcError ??= e;
          console.warn("[History] BTC transaction fetch failed:", e?.message);
        }
      }

      // Show Arch first when both fail. A 404 means no history yet.
      const decideBanner = (
        err: unknown,
        chain: "btc" | "arch",
      ): FetchBanner | null => {
        if (!err) return null;
        if (isIndexerNotFoundError(err)) return null;
        if (isIndexerRateLimitError(err)) {
          const retryAfterMs = hubRetryAfterMs(err) ?? RATE_LIMIT_RETRY_FALLBACK_MS;
          return { kind: "rate-limit", chain, retryAt: Date.now() + retryAfterMs };
        }
        if (isIndexerAuthError(err)) {
          return { kind: "auth", chain };
        }
        const message = err instanceof Error ? err.message : String(err);
        return { kind: "other", chain, message };
      };
      if (!isCurrent()) return;
      const nextBanner =
        decideBanner(archError, "arch") ?? decideBanner(btcError, "btc");
      if (nextBanner) setBanner(nextBanner);

      items.sort((a, b) => {
        const aPending = a.status === "pending" || a.status === "unconfirmed";
        const bPending = b.status === "pending" || b.status === "unconfirmed";
        if (aPending && !bPending) return -1;
        if (!aPending && bPending) return 1;
        const ta = timestampToMs(a.timestamp) ?? 0;
        const tb = timestampToMs(b.timestamp) ?? 0;
        return tb - ta;
      });

      setTransactions(items);
    } catch (e: any) {
      // Failure here means getIndexer / outer setup threw -- typically
      // a missing API key. Surface as an auth banner so the user knows
      // where to look.
      console.warn("[History] indexer client init failed:", e?.message);
      if (!isCurrent()) return;
      setBanner({
        kind: isIndexerAuthError(e) ? "auth" : "other",
        chain: "btc",
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [identityKey, archPage, archExplorer, btcExplorer]);

  useEffect(() => {
    fetchTransactions();
    // Leaving the page: whatever is still in flight has nowhere to land.
    return () => {
      latestFetch.current++;
    };
  }, [fetchTransactions]);

  // Direct-indexer builds spend the user's own key, so their banner
  // points at Settings instead of waiting the limit out.
  const busySeconds = useRetryCountdown(
    banner.kind === "rate-limit" && !USE_DIRECT_INDEXER ? banner.retryAt : null,
    () => void fetchTransactions(),
  );

  const filtered =
    tab === "all" ? transactions
    : tab === "arch" ? transactions.filter((tx) => tx.type === "arch" || tx.type === "apl")
    : transactions.filter((tx) => tx.type === "btc");
  const tabFailed = banner.kind !== "none" && (tab === "all" || tab === banner.chain);

  return (
    <>
      <div className="tab-head">
        <h2 className="tab-title">Activity</h2>
        <button
          type="button"
          className="refresh-btn history-refresh"
          title="Refresh activity"
          aria-label="Refresh activity"
          disabled={loading || busySeconds !== null}
          onClick={() => {
            if (archPage === 1) void fetchTransactions();
            else setArchPage(1);
          }}
        >
          <svg className={loading ? "refresh-icon spinning" : "refresh-icon"} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-3.6-7.2" />
            <polyline points="21 4 21 10 15 10" />
          </svg>
        </button>
      </div>
      <SegmentedControl<Tab>
        label="Filter activity by chain"
        className="history-filter"
        value={tab}
        onSelect={setTab}
        options={[
          { id: "all", label: "All" },
          { id: "arch", label: "Arch" },
          { id: "btc", label: "Bitcoin" },
        ]}
      />

      {banner.kind !== "none" && (
        <div className="warning-banner history-banner" role="status">
          {banner.kind === "rate-limit" && busySeconds !== null ? (
            <>
              <strong>Busy right now.</strong>{" "}
              {busySeconds > 0 ? `Retrying in ${busySeconds}s…` : "Retrying…"}
            </>
          ) : banner.kind === "rate-limit" ? (
            // Only direct-indexer builds get here (normal builds show the
            // countdown above). Their key is set at build time; Settings
            // has no indexer section.
            <>
              <strong>
                {banner.chain === "btc" ? "Bitcoin" : "Arch"} indexer rate-limited.
              </strong>{" "}
              The indexer API key this build uses is out of quota. Try again in
              a moment.
            </>
          ) : banner.kind === "auth" ? (
            USE_DIRECT_INDEXER ? (
              <>
                <strong>Indexer rejected the API key.</strong> Check the indexer
                API key this build uses.
              </>
            ) : (
              <>
                <strong>
                  Couldn&apos;t load {banner.chain === "btc" ? "Bitcoin" : "Arch"}{" "}
                  history.
                </strong>{" "}
                Arch servers turned the request down. Try again in a moment.
              </>
            )
          ) : (
            <>
              <strong>
                Couldn&apos;t load {banner.chain === "btc" ? "Bitcoin" : "Arch"}{" "}
                history.
              </strong>{" "}
              The indexer didn&apos;t respond. Anything shown may be incomplete.
            </>
          )}
          <div>
            <button className="link-btn" onClick={() => void fetchTransactions()} disabled={loading}>
              {loading ? "Retrying…" : "Retry"}
            </button>
          </div>
        </div>
      )}
      {loading && transactions.length === 0 ? (
        <div className="spinner-center">
          <div className="spinner" />
        </div>
      ) : filtered.length === 0 ? (
        // A failed load is not an empty history: the banner above says so.
        tabFailed ? null : transactions.length === 0 ? (
          <div className="empty-state">
            <EmptyStateArt kind="activity" />
            <div className="empty-state-title">No transactions yet</div>
          </div>
        ) : (
          // The wallet has activity, just none on the chain being filtered.
          <div className="empty-state">
            <EmptyStateArt kind="activity" />
            <div>No {tab === "btc" ? "Bitcoin" : "Arch"} transactions</div>
            <button className="link-btn" onClick={() => setTab("all")}>
              Show all activity
            </button>
          </div>
        )
      ) : (
        groupActivity(filtered).map((group) => (
          <section className="activity-group" key={group.label}>
            <h3>{group.label}</h3>
            <div className="activity-group-list">
              {group.items.map((tx) => (
                <ActivityRow key={`${tx.type}-${tx.txid}`} tx={tx} btcUsd={btcUsd} timeOnly={group.timeOnly} showChain={tab === "all"} />
              ))}
            </div>
          </section>
        ))
      )}

      {hasMoreArch && tab !== "btc" && (
        <button
          className="btn btn-secondary btn-full"
          style={{ marginTop: 12 }}
          onClick={() => {
            // A page that failed is asked for again: moving on would leave
            // its rows out of a list that reads as continuous.
            if (archFeed.current.pages.has(archPage)) setArchPage((p) => p + 1);
            else void fetchTransactions();
          }}
          disabled={loading}
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </>
  );
}
