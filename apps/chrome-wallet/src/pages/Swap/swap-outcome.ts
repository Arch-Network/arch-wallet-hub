/**
 * What the Swap page shows after a submit that did not cleanly confirm.
 *
 * A swap whose outcome is unknown must not read as "failed": the old page
 * showed an error, kept the amount and re-enabled "Confirm swap" on the
 * next quote, so a second click sent a second swap while the first could
 * still land. Only a definitive failure (rejected before submit, or failed
 * on chain) is an error; everything else is a pending swap that blocks
 * resubmitting until it resolves or the user dismisses it.
 */
import {
  isTransactionPendingError,
  waitForConfirmation,
  type WaitForConfirmationOptions,
} from "@arch/swap-engine";

export type PendingSwap = {
  /** Null when the submit reply was lost before we learned the txid. */
  txid: string | null;
  /**
   * `confirming`: still polling the chain for `txid`.
   * `unconfirmed`: not resolved — no txid, or polling ran out. The swap may
   * still land; the user checks the explorer / balances, then dismisses.
   */
  phase: "confirming" | "unconfirmed";
};

export type SwapErrorOutcome =
  | { kind: "pending"; pending: PendingSwap }
  | { kind: "failed"; message: string };

export function classifySwapError(err: unknown): SwapErrorOutcome {
  if (isTransactionPendingError(err)) {
    return {
      kind: "pending",
      pending: err.txid
        ? { txid: err.txid, phase: "confirming" }
        : { txid: null, phase: "unconfirmed" },
    };
  }
  return { kind: "failed", message: err instanceof Error ? err.message : "Swap failed" };
}

/** Background follow-up after the engine's own ~60 s budget: ~3 more minutes. */
export const BACKGROUND_CONFIRM: Required<Omit<WaitForConfirmationOptions, "signal">> = {
  maxAttempts: 90,
  intervalMs: 2_000,
};

export type FollowResult =
  | { kind: "confirmed" }
  | { kind: "failed"; message: string }
  | { kind: "unconfirmed" };

/**
 * Keep polling a pending swap. Resolves `failed` only when the chain says
 * so; running out of time (or losing the indexer) is `unconfirmed`.
 * Rejects only when `signal` aborts.
 */
export async function followPendingSwap(
  txid: string,
  opts: { signal?: AbortSignal; wait?: typeof waitForConfirmation } = {},
): Promise<FollowResult> {
  const wait = opts.wait ?? waitForConfirmation;
  try {
    await wait(txid, { ...BACKGROUND_CONFIRM, signal: opts.signal });
    return { kind: "confirmed" };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    if (isTransactionPendingError(err)) return { kind: "unconfirmed" };
    return { kind: "failed", message: err instanceof Error ? err.message : "Swap failed on chain" };
  }
}

export function pendingSwapCopy(p: PendingSwap): { title: string; detail: string } {
  if (p.phase === "confirming") {
    return {
      title: "Swap submitted — waiting for confirmation",
      detail: "Balances update when it confirms. Don't submit it again.",
    };
  }
  return p.txid
    ? {
        title: "Swap not confirmed yet",
        detail: "It may still go through. Check the explorer and your balances before swapping again.",
      }
    : {
        title: "Swap sent — status unknown",
        detail: "The swap server didn't answer, so it may have gone through. Check your balances before swapping again.",
      };
}
