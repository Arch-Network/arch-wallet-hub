import { IndexerRpcError, indexerRpc } from "@/lib/indexer/client";
import type { ProcessedTransaction, RuntimeTransaction } from "@/lib/arch/types";
import { TransactionPendingError } from "@/lib/arch/pending";
import { computeRuntimeTxid } from "@/lib/arch/txid";

/**
 * Submit a signed runtime transaction. Returns the txid emitted by the
 * validator. Throws `IndexerRpcError` on failure, including validator-side
 * rejections forwarded verbatim through the indexer.
 */
export async function submitTransaction(tx: RuntimeTransaction): Promise<string> {
  return indexerRpc<string>("send_transaction", tx);
}

/**
 * Fetch the on-chain status of a previously-submitted transaction.
 * Returns `null` when neither the indexer nor the validator has a record
 * yet — treat as "still pending."
 */
export async function fetchTransactionStatus(
  txid: string,
): Promise<ProcessedTransaction | null> {
  return indexerRpc<ProcessedTransaction | null>(
    "get_processed_transaction",
    { tx_id: txid },
  );
}

/**
 * Lifecycle label derived from a `ProcessedTransaction`.
 *
 *   `pending`     — indexer/validator hasn't seen the tx yet
 *   `processing`  — seen, not yet finalised
 *   `processed`   — finalised successfully
 *   `failed`      — rejected on chain
 */
export type ChainStatus = "pending" | "processing" | "processed" | "failed";

/**
 * Map a status response to a `ChainStatus`.
 *
 * Accepts the indexer's PascalCase (`Processed`, `Failed`, `Queued`) and
 * the validator's lowercase wire format. Unrecognized statuses map to
 * `processing` so callers keep polling rather than terminating early.
 */
export function classifyTransactionStatus(
  tx: ProcessedTransaction | null,
): ChainStatus {
  if (!tx) return "pending";
  const t = tx.status?.type?.toLowerCase();
  if (t === "processed") return "processed";
  if (t === "failed") return "failed";
  return "processing";
}

/**
 * Pull the human-readable failure reason out of a failed
 * `ProcessedTransaction`. Returns `null` for any non-failed status.
 */
export function getFailureReason(tx: ProcessedTransaction | null): string | null {
  if (!tx) return null;
  if (tx.status?.type?.toLowerCase() !== "failed") return null;
  const failed = tx.status as { type: string; message?: string };
  return failed.message ?? "Transaction failed on chain";
}

const CONFIRM_POLL_INTERVAL_MS = 2_000;
const CONFIRM_MAX_ATTEMPTS = 30; // ≈ 60s budget at 2s intervals

/** JSON-RPC "Internal error": the server failed somewhere, possibly after accepting. */
const JSON_RPC_INTERNAL_ERROR = -32603;
/** arch-indexer / bootnode transport error forwarding `send_transaction` to the upstream node. */
const INDEXER_UPSTREAM_ERROR = -32001;
/** Arch validator `RpcTransactionError::GossipError` forwarding from a non-leader to the leader. */
const VALIDATOR_GOSSIP_ERROR = 1007;

function isAmbiguousRpcSubmitError(code: number | undefined, message: string): boolean {
  if (
    code === JSON_RPC_INTERNAL_ERROR ||
    code === INDEXER_UPSTREAM_ERROR ||
    code === VALIDATOR_GOSSIP_ERROR
  ) {
    return true;
  }
  // Validator `TransactionPoolError::TxExists` returns -32600 "transaction already exists in pool":
  // the transaction is already in flight, so it must be followed rather than retried.
  return /already exists/i.test(message);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type WaitForConfirmationOptions = {
  /** Polls before giving up (default 30). */
  maxAttempts?: number;
  /** Delay before each poll (default 2s). */
  intervalMs?: number;
  /** Stops polling; the promise rejects with the signal's reason. */
  signal?: AbortSignal;
};

/**
 * Poll until the given txid resolves to `processed` or `failed`.
 *
 * Resolves on success and throws a plain `Error` when the chain reports
 * the transaction failed — the only definitive failure. When the poll
 * budget runs out first (not finalised yet, or the indexer unreachable
 * throughout), throws `TransactionPendingError`: the transaction may still
 * land, so callers must treat it as pending, not failed. Transport errors
 * fold into the shared budget.
 */
export async function waitForConfirmation(
  txid: string,
  options: WaitForConfirmationOptions = {},
): Promise<void> {
  const maxAttempts = options.maxAttempts ?? CONFIRM_MAX_ATTEMPTS;
  const intervalMs = options.intervalMs ?? CONFIRM_POLL_INTERVAL_MS;
  let lastTransportError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await sleep(intervalMs, options.signal);

    let result: ProcessedTransaction | null;
    try {
      result = await fetchTransactionStatus(txid);
      if (options.signal?.aborted) throw options.signal.reason;
      lastTransportError = null;
    } catch (err) {
      if (options.signal?.aborted) throw options.signal.reason;
      lastTransportError = err;
      // -32602 here is a known indexer-side hybrid-forward bug during
      // the pending window; the next poll usually succeeds. Suppress
      // the warn so the console only reflects actionable anomalies.
      const isKnownIndexerForwardBug =
        err instanceof IndexerRpcError && err.code === -32602;
      if (!isKnownIndexerForwardBug) {
        console.warn(
          `waitForConfirmation transport error (attempt ${attempt}/${maxAttempts})`,
          err,
        );
      }
      continue;
    }

    const status = classifyTransactionStatus(result);
    if (status === "processed") return;
    if (status === "failed") {
      // Log the full `ProcessedTransaction` — the toast surfaces only
      // the one-line reason, but `logs`, `rollback_status`, and the
      // instruction tree are what diagnose a program error.
      console.error("[indexer] Transaction failed on chain", {
        txid,
        reason: getFailureReason(result),
        result,
      });
      throw new Error(
        getFailureReason(result) ?? "Transaction failed on chain",
      );
    }
  }

  const waitedS = Math.round((maxAttempts * intervalMs) / 1000);
  if (lastTransportError) {
    console.warn("[indexer] Confirmation poll exhausted with transport errors", {
      txid,
      attempts: maxAttempts,
      lastError: lastTransportError,
    });
    throw new TransactionPendingError(
      txid,
      "status-unavailable",
      `Could not check transaction ${txid} for ${waitedS}s; it may still confirm`,
      { cause: lastTransportError },
    );
  }
  console.warn("[indexer] Transaction not confirmed in time", {
    txid,
    attempts: maxAttempts,
    totalWaitMs: maxAttempts * intervalMs,
  });
  throw new TransactionPendingError(
    txid,
    "not-confirmed",
    `Transaction ${txid} not confirmed after ${waitedS}s; it may still confirm`,
  );
}

/**
 * True when a `submitTransaction` error means the transaction was turned
 * away (a JSON-RPC error from the validator/indexer, or a 4xx), so it
 * cannot land. Anything else — timeout, dropped connection, 5xx,
 * unreadable reply — may have come after the transaction was accepted.
 */
export function isDefinitiveSubmitRejection(err: unknown): boolean {
  if (!(err instanceof IndexerRpcError)) return false;
  if (err.code !== undefined) return !isAmbiguousRpcSubmitError(err.code, err.message);
  const status = err.httpStatus;
  return status !== undefined && status >= 400 && status < 500 && status !== 408;
}

/**
 * Submit a runtime transaction and wait for it to confirm. Returns the
 * txid emitted by the validator.
 *
 * The txid is computed locally first, so a submit whose reply is lost
 * still yields something to follow: that case throws
 * `TransactionPendingError` carrying the txid, as does a confirmation that
 * outlasts the poll budget.
 */
export async function submitAndConfirm(tx: RuntimeTransaction): Promise<string> {
  const localTxid = await computeRuntimeTxid(tx);
  let txid: string;
  try {
    const rawTxid = await submitTransaction(tx);
    if (typeof rawTxid !== "string" || rawTxid.length === 0) {
      throw new Error("send_transaction reply had no txid");
    }
    txid = rawTxid;
  } catch (err) {
    if (isDefinitiveSubmitRejection(err)) throw err;
    console.warn("[indexer] send_transaction reply lost; following the local txid", {
      txid: localTxid,
      err,
    });
    throw new TransactionPendingError(
      localTxid,
      "submit-unanswered",
      "The transaction was sent but the network did not answer; it may still confirm",
      { cause: err },
    );
  }
  if (txid !== localTxid) {
    console.warn("[indexer] validator txid differs from the local one", { txid, localTxid });
  }
  await waitForConfirmation(txid);
  return txid;
}

/**
 * Build a faucet-funded create-account transaction. The returned tx
 * already has the faucet's signature at position 0; the caller adds
 * the account-key signature and submits.
 *
 * Wire format: `create_account_with_faucet(pubkey: Pubkey)` where
 * `Pubkey` serialises as a flat 32-element u8 array — so `params` is
 * the byte array directly, not wrapped in a positional array.
 */
export async function buildCreateAccountWithFaucetTransaction(
  pubkey: Uint8Array,
): Promise<RuntimeTransaction> {
  return indexerRpc<RuntimeTransaction>(
    "create_account_with_faucet",
    Array.from(pubkey),
  );
}
