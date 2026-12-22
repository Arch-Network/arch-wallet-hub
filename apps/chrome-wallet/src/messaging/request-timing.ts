/**
 * How long a dapp request may take, on both sides of the bridge. The page
 * must wait longer than the wallet can still act on a request: a page that
 * gives up first retries, and the first request could then be approved too.
 *
 *   0 ....... TTL ............ TTL + grace ........ page timeout
 *   approve   submission under    answered at the    "Request timed out"
 *   allowed   way may finish      latest by here
 *
 * Imported by the injected provider, so this file has no dependencies.
 */

import type { MessageType, PendingRequest } from "./types";

/** A request can't be approved, or start submitting, after this long. */
export const PENDING_REQUEST_TTL_MS = 5 * 60 * 1000;

/** Extra time for a submission that started before the TTL to report back. */
export const SUBMIT_GRACE_MS = 3 * 60 * 1000;

/** Covers the once-a-minute expiry sweep and message delivery. */
const PAGE_TIMEOUT_MARGIN_MS = 2 * 60 * 1000;

export const APPROVAL_TIMEOUT_MS = PENDING_REQUEST_TTL_MS + SUBMIT_GRACE_MS + PAGE_TIMEOUT_MARGIN_MS;

const DEFAULT_TIMEOUT_MS = 120_000;

/** Requests that can wait on the user in the Approve window. */
const APPROVAL_TYPES: ReadonlySet<string> = new Set<MessageType>([
  "CONNECT",
  "SEND_TRANSFER",
  "SEND_TOKEN_TRANSFER",
  "SIGN_MESSAGE",
  "SIGN_ARCH_MESSAGE_HASH",
  "SIGN_PSBT",
]);

/** How long the page waits for an answer to a request of this type. */
export function pageTimeoutMs(type: string): number {
  return APPROVAL_TYPES.has(type) ? APPROVAL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

export function isPendingRequestExpired(req: Pick<PendingRequest, "createdAt">, now: number): boolean {
  return now - req.createdAt > PENDING_REQUEST_TTL_MS;
}

/** Whether the service worker should answer `req` as expired. */
export function isPendingRequestOverdue(req: Pick<PendingRequest, "createdAt" | "inFlight">, now: number): boolean {
  const graceMs = req.inFlight?.submitting ? SUBMIT_GRACE_MS : 0;
  return now - req.createdAt > PENDING_REQUEST_TTL_MS + graceMs;
}
