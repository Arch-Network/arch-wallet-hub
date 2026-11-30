import type { BtcAddressRuneBalance, BtcAddressRunesResponse, BtcRuneMetadata } from "../../utils/indexer";
import { isIndexerRateLimitError } from "../../utils/indexer";
import { isEmptyResultError } from "../../utils/load-failure";

export interface RuneView {
  runeId: string;
  spacedName: string;
  symbol?: string;
  /** Held by the ordinals address; null when not held (e.g. arrived from history). */
  balance: BtcAddressRuneBalance | null;
  /** The balance read failed, so the held amount is unknown (not zero). */
  balanceUnavailable: boolean;
  /** Etching/supply metadata; null when the rune-metadata lookup failed. */
  meta: BtcRuneMetadata | null;
  /** Best known divisibility (balance preferred, then metadata). */
  divisibility?: number;
}

export type RuneViewResult =
  | { kind: "ok"; view: RuneView }
  | { kind: "not-found" }
  | { kind: "error"; error: unknown };

/**
 * Combine the balance and metadata reads. A failed read is an unknown,
 * not an absence: the page says so instead of showing 0 or "not found".
 * `balRes` is undefined when the account has no ordinals address on the
 * network, so there is nothing to read.
 */
export function runeViewFromResults(
  runeId: string,
  balRes: PromiseSettledResult<BtcAddressRunesResponse | null | undefined> | undefined,
  metaRes: PromiseSettledResult<BtcRuneMetadata | null | undefined>,
): RuneViewResult {
  const balanceFailed = balRes?.status === "rejected" && !isEmptyResultError(balRes.reason);
  const metaFailed = metaRes.status === "rejected" && !isEmptyResultError(metaRes.reason);
  const balance =
    balRes?.status === "fulfilled"
      ? (balRes.value?.balances ?? []).find((b) => b.rune_id === runeId) ?? null
      : null;
  const meta = metaRes.status === "fulfilled" ? metaRes.value ?? null : null;

  if (!balance && !meta) {
    if (balanceFailed || metaFailed) {
      const balErr = balanceFailed ? balRes.reason : undefined;
      const metaErr = metaFailed ? metaRes.reason : undefined;
      const error = isIndexerRateLimitError(metaErr)
        ? metaErr
        : isIndexerRateLimitError(balErr)
          ? balErr
          : metaErr ?? balErr;
      return { kind: "error", error };
    }
    return { kind: "not-found" };
  }

  return {
    kind: "ok",
    view: {
      runeId,
      spacedName: balance?.spaced_name || meta?.spaced_name || runeId,
      symbol: balance?.symbol || meta?.symbol,
      balance,
      balanceUnavailable: balanceFailed,
      meta,
      divisibility: balance?.divisibility ?? meta?.divisibility ?? undefined,
    },
  };
}
