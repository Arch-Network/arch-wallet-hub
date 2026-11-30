import type { FeeTierId } from "./btc-fee-tiers";

/**
 * Bookkeeping for re-preparing a BTC send when the user switches fee
 * tier on the review screen. Each prepare is async (UTXOs, fee
 * estimates), so two quick tier clicks can resolve out of order, and a
 * click on "Confirm & Sign" mid-prepare would sign the PSBT for the
 * previous tier. These helpers keep only the latest prepare and only
 * allow signing a PSBT built for the tier the picker shows.
 */

/** Hands out tickets; only the most recently issued one is current. */
export interface LatestOnly {
  begin(): number;
  isCurrent(ticket: number): boolean;
  /** Make every outstanding ticket stale (e.g. the user left the review screen). */
  cancel(): void;
}

export function createLatestOnly(): LatestOnly {
  let current = 0;
  return {
    begin() {
      current += 1;
      return current;
    },
    isCurrent(ticket) {
      return ticket === current;
    },
    cancel() {
      current += 1;
    },
  };
}

export interface PreparedForTier {
  feeTierId: FeeTierId;
}

/** Signing is only allowed for a settled PSBT built at the tier the picker shows. */
export function canSignPreparedBtc(input: {
  preparing: boolean;
  prepared: PreparedForTier | null;
  selectedTierId: FeeTierId;
}): boolean {
  return !input.preparing && input.prepared !== null && input.prepared.feeTierId === input.selectedTierId;
}

/**
 * Tier the picker should show after a re-prepare failed: the tier of
 * the PSBT that is still on screen, or the requested one if there is
 * none.
 */
export function feeTierAfterFailedPrepare(
  requested: FeeTierId,
  prepared: PreparedForTier | null,
): FeeTierId {
  return prepared?.feeTierId ?? requested;
}
