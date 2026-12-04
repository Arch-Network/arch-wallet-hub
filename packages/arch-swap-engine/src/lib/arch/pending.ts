/**
 * Why a submitted transaction's outcome is not known yet.
 *
 * - `not-confirmed`: it was accepted (we have its txid) but did not
 *   finalise within the confirmation budget.
 * - `status-unavailable`: the indexer could not be reached for the whole
 *   confirmation budget, so its status is unknown.
 * - `submit-unanswered`: the submit request may have reached the server,
 *   but its reply was lost (timeout, dropped connection, 5xx).
 */
export type TransactionPendingReason =
  | "not-confirmed"
  | "status-unavailable"
  | "submit-unanswered";

/**
 * The transaction may still land. Callers must NOT show this as a failure
 * or let the user resubmit: report it as submitted / pending, keep checking
 * `txid` when there is one, and refresh balances.
 */
export class TransactionPendingError extends Error {
  readonly txid: string | null;
  readonly reason: TransactionPendingReason;

  constructor(
    txid: string | null,
    reason: TransactionPendingReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "TransactionPendingError";
    this.txid = txid;
    this.reason = reason;
  }
}

export function isTransactionPendingError(err: unknown): err is TransactionPendingError {
  return (
    err instanceof TransactionPendingError ||
    (err instanceof Error && err.name === "TransactionPendingError" && "reason" in err)
  );
}
