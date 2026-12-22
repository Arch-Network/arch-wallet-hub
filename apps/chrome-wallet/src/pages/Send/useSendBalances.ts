import { useCallback, useEffect, useState } from "react";
import type { NetworkId, WalletAccount } from "../../state/types";
import { localArchAddress } from "../../utils/account-arch-address";
import { enrichIndexerTokens } from "../../utils/enrich-token";
import { getIndexer, type AccountTokensResponse, type BtcAddressSummary } from "../../utils/indexer";
import { isEmptyResultError } from "../../utils/load-failure";
import { TimeoutError } from "../../utils/timeout";
import { fetchWalletOverview } from "../../utils/wallet-overview";

/** A failed read stays `error`: it must never be shown as a zero balance. */
export type Loaded<T> =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "loaded"; value: T };

export interface BtcBalance {
  confirmed: number;
  pending: number;
  /**
   * Sats locked in inscription / rune outputs. Drives the MAX button
   * (caps at spendable, not total) and the asset-row subtitle. Stays
   * 0 on mainnet during sync since the indexer omits the field.
   */
  protectedSats: number;
}

export interface TokenHolding {
  mint: string;
  tokenAccount?: string;
  balance: number;
  rawAmount: string;
  decimals: number;
  symbol?: string;
  name?: string;
  uiAmount: string;
  image?: string;
}

/** A read still unanswered after this long is shown as failed; a late answer replaces that. */
export const BALANCE_TIMEOUT_MS = 8_000;

const LOADING = { status: "loading" } as const;

function failed(error: unknown): { status: "error"; error: unknown } {
  return { status: "error", error };
}

export function btcBalanceFromSummary(summary: BtcAddressSummary | null): BtcBalance {
  const btcSummary = summary as any;
  let confirmed = 0;
  let pending = 0;

  if (btcSummary?.chain_stats) {
    confirmed = (btcSummary.chain_stats.funded_txo_sum ?? 0) - (btcSummary.chain_stats.spent_txo_sum ?? 0);
    pending = (btcSummary.mempool_stats?.funded_txo_sum ?? 0) - (btcSummary.mempool_stats?.spent_txo_sum ?? 0);
  } else if (Array.isArray(btcSummary?.outputs)) {
    for (const utxo of btcSummary.outputs) {
      const val = Number(utxo.value ?? 0);
      if (utxo.spent?.spent) continue;
      if (utxo.status?.confirmed) {
        confirmed += val;
      } else {
        pending += val;
      }
    }
  } else if (typeof btcSummary?.value === "number") {
    confirmed = btcSummary.value;
  }

  return {
    confirmed,
    pending,
    protectedSats: typeof btcSummary?.protected_value === "number" ? btcSummary.protected_value : 0,
  };
}

async function loadHeldTokens(ownerAddress: string, network: NetworkId): Promise<TokenHolding[]> {
  const indexer = await getIndexer();
  let rawTokens: AccountTokensResponse["tokens"] = [];
  try {
    rawTokens = (await indexer.getAccountTokens(ownerAddress))?.tokens ?? [];
  } catch (e) {
    // The indexer 404s an account it has never seen: no tokens yet.
    if (!isEmptyResultError(e)) throw e;
  }
  // Route through the shared enrichment pipeline so the wallet's
  // known-mints registry (e.g. wrapped BTC → "aBTC") wins over
  // raw indexer fields. This keeps the asset picker, send form,
  // and confirmation step consistent with the Tokens/Dashboard
  // pages.
  const enriched = await enrichIndexerTokens(rawTokens, network, indexer);
  return enriched.map((e) => ({
    mint: e.mint,
    tokenAccount: e.tokenAccount || undefined,
    balance: e.balance,
    rawAmount: String(e.balance),
    decimals: e.decimals,
    symbol: e.symbol,
    name: e.name,
    uiAmount: e.uiAmount,
    image: e.image,
  }));
}

/**
 * Balances for the Send page, each loaded on its own so one failure doesn't
 * hide the others. `btcAddress` is the address BTC sends spend from.
 */
export function useSendBalances(account: WalletAccount | null, btcAddress: string, network: NetworkId) {
  const [btc, setBtc] = useState<Loaded<BtcBalance>>(LOADING);
  const [archLamports, setArchLamports] = useState<Loaded<string>>(LOADING);
  const [tokens, setTokens] = useState<Loaded<TokenHolding[]>>(LOADING);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!account) return;
    // Balances on screen belong to the previous account / network (or
    // address): don't show them, or let MAX use them, until this load
    // lands. A slow load for the previous one must not land after it.
    let cancelled = false;
    setBtc(LOADING);
    setArchLamports(LOADING);
    setTokens(LOADING);

    const timeout = setTimeout(() => {
      const timedOut = failed(new TimeoutError("Timed out"));
      setBtc((prev) => (prev.status === "loading" ? timedOut : prev));
      setArchLamports((prev) => (prev.status === "loading" ? timedOut : prev));
      setTokens((prev) => (prev.status === "loading" ? timedOut : prev));
    }, BALANCE_TIMEOUT_MS);

    const archAddress = localArchAddress(account);

    const loadOverview = async () => {
      const { btc: b, arch: a } = await fetchWalletOverview(await getIndexer(), {
        inputAddress: account.btcAddress,
        archAccountAddress: archAddress,
        btcAddress,
      });
      if (cancelled) return;
      setBtc(
        b.summaryError || b.summaryTimedOut
          ? failed(b.summaryError ?? new TimeoutError("Timed out"))
          : { status: "loaded", value: btcBalanceFromSummary(b.summary) },
      );
      setArchLamports(
        a.accountError || a.accountTimedOut
          ? failed(a.accountError ?? new TimeoutError("Timed out"))
          : { status: "loaded", value: String(a.account?.lamports_balance ?? 0) },
      );
    };

    loadOverview().catch((e) => {
      if (cancelled) return;
      setBtc(failed(e));
      setArchLamports(failed(e));
    });
    loadHeldTokens(archAddress || account.btcAddress, network).then(
      (value) => {
        if (!cancelled) setTokens({ status: "loaded", value });
      },
      (e) => {
        if (!cancelled) setTokens(failed(e));
      },
    );

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [
    account?.id,
    account?.btcAddress,
    account?.archAddress,
    account?.publicKeyHex,
    btcAddress,
    network,
    reloadKey,
  ]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  return { btc, archLamports, tokens, reload };
}
