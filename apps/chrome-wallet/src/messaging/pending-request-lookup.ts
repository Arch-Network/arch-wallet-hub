import { PENDING_REQUEST_TTL_MS } from "./pending-requests";
import type { PendingRequest } from "./types";

export type PendingRequestLookup =
  | { state: "found"; request: PendingRequest }
  | { state: "unavailable" };

export interface LookupOptions {
  /** Sends GET_PENDING_REQUEST to the service worker. */
  send: (message: { type: "GET_PENDING_REQUEST"; requestId: string }) => Promise<unknown>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Asks this many times before giving up (the worker may be waking). */
  attempts?: number;
  retryDelayMs?: number;
}

export function isPendingRequestExpired(req: Pick<PendingRequest, "createdAt">, now: number): boolean {
  return now - req.createdAt > PENDING_REQUEST_TTL_MS;
}

/** Milliseconds until `req` expires (0 when it already has). */
export function msUntilPendingRequestExpires(req: Pick<PendingRequest, "createdAt">, now: number): number {
  return Math.max(0, req.createdAt + PENDING_REQUEST_TTL_MS - now);
}

/**
 * Fetch the Approve page's request from the service worker. Resolves
 * "unavailable" when it isn't there after a few tries (answered,
 * rejected, cleared by a lock) or has expired, so the page can say so
 * instead of spinning.
 */
export async function lookupPendingRequest(
  requestId: string | undefined,
  opts: LookupOptions,
): Promise<PendingRequestLookup> {
  if (!requestId) return { state: "unavailable" };
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = Math.max(1, opts.attempts ?? 4);
  const delay = opts.retryDelayMs ?? 250;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(delay * i);
    let response: unknown = null;
    try {
      response = await opts.send({ type: "GET_PENDING_REQUEST", requestId });
    } catch {
      response = null; // worker restarting; ask again
    }
    const req = response as PendingRequest | null;
    if (req && typeof req === "object" && req.id === requestId) {
      return isPendingRequestExpired(req, now()) ? { state: "unavailable" } : { state: "found", request: req };
    }
  }
  return { state: "unavailable" };
}
