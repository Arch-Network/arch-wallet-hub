/**
 * Submit a signed Hub signing request and classify the outcome so a
 * transfer that may have gone through is never shown as failed.
 *
 * Showing "failed" for a transfer whose broadcast reply was lost let users
 * press Confirm again, which signs a NEW request (new blockhash) and sends
 * twice. Here:
 *   - `succeeded`  — confirmed on chain.
 *   - `pending`    — sent, outcome not known yet (`txid` when we have it).
 *                    Show "Submitted — confirming" and poll; never retry.
 *   - `failed`     — definitive: the Hub/node refused it, or it failed on
 *                    chain. Safe to show as an error.
 * An error the Hub answered before submitting (4xx) is still thrown.
 */
import type {
  GetSigningRequestResponse,
  SubmitSigningRequest,
  SubmitSigningResponse,
} from "@arch-network/wallet-hub-sdk";
import { isHubRateLimitError } from "./hub-rate-limit";
import { walletHubErrorStatus } from "./sdk";

export type HubSubmitOutcome =
  | { kind: "succeeded"; signingRequestId: string; txid: string | null; result: unknown }
  | { kind: "pending"; signingRequestId: string; txid: string | null; result: unknown }
  | { kind: "failed"; signingRequestId: string; txid: string | null; message: string };

type HubClient = {
  submitSigningRequest(id: string, body: SubmitSigningRequest): Promise<SubmitSigningResponse>;
  getSigningRequest(id: string): Promise<GetSigningRequestResponse>;
};

function txidOf(value: unknown): string | null {
  const v = value as { txid?: unknown; txidHex?: unknown } | null | undefined;
  if (typeof v?.txid === "string" && v.txid) return v.txid;
  if (typeof v?.txidHex === "string" && v.txidHex) return v.txidHex;
  return null;
}

function failureMessage(error: unknown): string {
  const e = error as { message?: unknown; status?: { message?: unknown } } | null | undefined;
  if (typeof e?.status?.message === "string" && e.status.message) {
    return `Transaction failed on chain: ${e.status.message}`;
  }
  if (typeof e?.message === "string" && e.message) return e.message;
  return "Transaction failed on chain";
}

/**
 * Map a Hub status to an outcome. `pending` (never submitted) maps to
 * null: the caller decides what that means.
 */
export function outcomeFromHubStatus(
  signingRequestId: string,
  status: string,
  result: unknown,
  error: unknown = null,
): HubSubmitOutcome | null {
  switch (status) {
    case "succeeded":
      return { kind: "succeeded", signingRequestId, txid: txidOf(result), result };
    case "failed": {
      // The submit route returns failure details as `result`; GET as `error`.
      const details = error ?? result;
      return {
        kind: "failed",
        signingRequestId,
        txid: txidOf(details) ?? txidOf(result),
        message: failureMessage(details),
      };
    }
    case "pending":
      return null;
    default:
      // `submitted`, and any status a newer Hub adds: not final.
      return { kind: "pending", signingRequestId, txid: txidOf(result), result };
  }
}

/**
 * True when a submit error does not tell us whether the Hub broadcast:
 * no HTTP answer (network error, timeout), a 5xx or 408, or a 409 (the
 * request was already submitted).
 */
export function isAmbiguousSubmitError(err: unknown): boolean {
  if (isHubRateLimitError(err)) return false;
  const status = walletHubErrorStatus(err);
  if (status === null) return true;
  return status >= 500 || status === 408 || status === 409;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function submitSigningRequestSafely(
  client: HubClient,
  signingRequestId: string,
  body: SubmitSigningRequest,
  opts: { recheckDelaysMs?: number[] } = {},
): Promise<HubSubmitOutcome> {
  let submitError: unknown;
  try {
    const res = await client.submitSigningRequest(signingRequestId, body);
    const outcome = outcomeFromHubStatus(signingRequestId, res.status, res.result);
    // A submit never answers `pending`; if it does, treat it as unknown.
    return outcome ?? { kind: "pending", signingRequestId, txid: null, result: res.result };
  } catch (err) {
    if (!isAmbiguousSubmitError(err)) throw err;
    submitError = err;
  }

  // The request may have reached the Hub. Ask it what happened before
  // reporting anything. `pending` right after a dropped connection can
  // mean the Hub is still working on it, so look a couple more times.
  const delays = opts.recheckDelaysMs ?? [0, 1_500, 3_000];
  let reachedHub = false;
  for (const delay of delays) {
    if (delay) await sleep(delay);
    let row: GetSigningRequestResponse;
    try {
      row = await client.getSigningRequest(signingRequestId);
    } catch {
      continue;
    }
    reachedHub = true;
    const outcome = outcomeFromHubStatus(signingRequestId, row.status, row.result, row.error);
    if (outcome) return outcome;
  }
  // The Hub says it never took the signature: the original error stands.
  if (reachedHub) throw submitError;
  // Couldn't reach the Hub at all: we can't rule out that it broadcast.
  return { kind: "pending", signingRequestId, txid: null, result: null };
}

/**
 * Poll the Hub (whose GET reconciles the request against the chain) until
 * the request is final, `timeoutMs` passes, or `signal` aborts. Returns
 * the last known outcome — still `pending` on timeout.
 */
export async function pollSigningRequestOutcome(
  client: Pick<HubClient, "getSigningRequest">,
  start: HubSubmitOutcome,
  opts: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<HubSubmitOutcome> {
  const intervalMs = opts.intervalMs ?? 3_000;
  const deadline = Date.now() + (opts.timeoutMs ?? 180_000);
  let last = start;
  while (last.kind === "pending" && Date.now() < deadline && !opts.signal?.aborted) {
    await sleep(intervalMs);
    if (opts.signal?.aborted) break;
    try {
      const row = await client.getSigningRequest(start.signingRequestId);
      const next = outcomeFromHubStatus(start.signingRequestId, row.status, row.result, row.error);
      if (next) last = { ...next, txid: next.txid ?? last.txid } as HubSubmitOutcome;
    } catch {
      /* keep polling: the Hub may be briefly unreachable */
    }
  }
  return last;
}
