/**
 * Per-route+target failure backoff and retry cap for noisy Hub indexer routes:
 *   - POST /v1/indexer/arch/rpc
 *   - GET  /v1/indexer/btc/address/:address/runes
 *   - GET  /v1/indexer/btc/address/:address/inscriptions
 *
 * When the upstream indexer returns 5xx for an address, the Hub answers 502
 * with a `Retry-After` header. Without client-side gating, UI refreshes and
 * tab switches re-issue the same failing call 17-26 times in a 5-minute window.
 *
 * Policy:
 *   - On 5xx: exponential backoff with +0..25% jitter (respecting `Retry-After`),
 *     capped at `INDEXER_ROUTE_MAX_RETRIES` (3) retries (4 total attempts).
 *   - On 4xx, or once the retries run out: cool down for
 *     `INDEXER_ROUTE_COOLDOWN_MS`, then let one call through. If that fails
 *     too, cool down again.
 *   - Calls arriving during a backoff or cooldown fail fast locally with the
 *     last `HubIndexerError` without hitting the network.
 *   - On 2xx: clear failure state so future calls start fresh.
 */

import { HubIndexerError } from "./hub-error";

export const INDEXER_ROUTE_MAX_RETRIES = 3;
export const INDEXER_ROUTE_BASE_BACKOFF_MS = 5_000;
export const INDEXER_ROUTE_MAX_BACKOFF_MS = 300_000;
export const INDEXER_ROUTE_COOLDOWN_MS = INDEXER_ROUTE_MAX_BACKOFF_MS;
export const INDEXER_ROUTE_JITTER_RATIO = 0.25;
const MAX_TRACKED_KEYS = 500;

export interface RouteFailureRecord {
  failures: number;
  blockedUntil: number;
  lastError: {
    message: string;
    status: number;
    upstreamStatus?: number;
    requestId?: string;
    code?: string;
  };
}

/**
 * Exponential backoff with jitter for the `failureCount`-th consecutive 5xx
 * (1-based). Never waits less than the Hub's `Retry-After` when present.
 */
export function computeRouteBackoffMs(
  failureCount: number,
  retryAfterMs: number | null,
  random: () => number = Math.random,
): number {
  const base = Math.max(retryAfterMs ?? 0, INDEXER_ROUTE_BASE_BACKOFF_MS);
  const exponential = base * 2 ** Math.max(0, failureCount - 1);
  const jittered = exponential * (1 + random() * INDEXER_ROUTE_JITTER_RATIO);
  return Math.min(INDEXER_ROUTE_MAX_BACKOFF_MS, jittered);
}

/** Deterministic key fragment for JSON-RPC params so equal params share one bucket. */
export function stableRpcParamsKey(params: unknown): string {
  if (params === undefined) return "null";
  const seen = new WeakSet<object>();
  return JSON.stringify(params, (_k, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (seen.has(value)) return null;
      seen.add(value);
      const record = value as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(record).sort()) sorted[k] = record[k];
      return sorted;
    }
    return value;
  });
}

function isPermanentClientError(status: number, upstreamStatus: number | undefined): boolean {
  // Direct 4xx from the Hub (429 is handled earlier by hub-rate-limit.ts).
  if (status >= 400 && status < 500 && status !== 429) return true;
  // Hub 502 wrapping an upstream 4xx client error (leave 404 "unseen address" and 429 alone).
  if (
    status === 502 &&
    upstreamStatus !== undefined &&
    upstreamStatus >= 400 &&
    upstreamStatus < 500 &&
    upstreamStatus !== 404 &&
    upstreamStatus !== 429
  ) {
    return true;
  }
  return false;
}

export interface RouteBackoffTracker {
  assertAllowed(key: string, now?: number): void;
  recordSuccess(key: string): void;
  recordFailure(
    key: string,
    info: {
      status: number;
      upstreamStatus?: number;
      retryAfterMs: number | null;
      message: string;
      requestId?: string;
      code?: string;
    },
    now?: number,
    random?: () => number,
  ): void;
  getState(key: string): RouteFailureRecord | undefined;
  clear(): void;
}

export function createRouteBackoffTracker(): RouteBackoffTracker {
  const failuresByKey = new Map<string, RouteFailureRecord>();

  function setEntry(key: string, record: RouteFailureRecord): void {
    failuresByKey.delete(key);
    failuresByKey.set(key, record);
    if (failuresByKey.size > MAX_TRACKED_KEYS) {
      const oldest = failuresByKey.keys().next().value;
      if (oldest !== undefined) failuresByKey.delete(oldest);
    }
  }

  return {
    assertAllowed(key: string, now = Date.now()): void {
      const state = failuresByKey.get(key);
      if (!state) return;
      if (state.blockedUntil > now) {
        throw new HubIndexerError(state.lastError.message, {
          status: state.lastError.status,
          upstreamStatus: state.lastError.upstreamStatus,
          requestId: state.lastError.requestId,
          code: state.lastError.code,
        });
      }
    },

    recordSuccess(key: string): void {
      failuresByKey.delete(key);
    },

    recordFailure(key, info, now = Date.now(), random = Math.random): void {
      const lastError = {
        message: info.message,
        status: info.status,
        upstreamStatus: info.upstreamStatus,
        requestId: info.requestId,
        code: info.code,
      };

      if (isPermanentClientError(info.status, info.upstreamStatus)) {
        setEntry(key, {
          failures: 1,
          blockedUntil: now + INDEXER_ROUTE_COOLDOWN_MS,
          lastError,
        });
        return;
      }

      // Upstream 404 wrapped in Hub 502 is "unseen address", not a server failure.
      if (info.status === 502 && info.upstreamStatus === 404) return;

      if (info.status < 500 || info.status >= 600) return;

      const prev = failuresByKey.get(key);
      // Do not escalate for concurrent requests that were already in flight
      // when a backoff window started.
      if (prev && now < prev.blockedUntil) {
        return;
      }

      const failures = (prev?.failures ?? 0) + 1;
      // 1 initial attempt + up to INDEXER_ROUTE_MAX_RETRIES retries.
      if (failures > INDEXER_ROUTE_MAX_RETRIES) {
        setEntry(key, {
          failures,
          blockedUntil: now + INDEXER_ROUTE_COOLDOWN_MS,
          lastError,
        });
        return;
      }

      const waitMs = computeRouteBackoffMs(failures, info.retryAfterMs, random);
      setEntry(key, {
        failures,
        blockedUntil: now + waitMs,
        lastError,
      });
    },

    getState(key: string): RouteFailureRecord | undefined {
      return failuresByKey.get(key);
    },

    clear(): void {
      failuresByKey.clear();
    },
  };
}

/** Module-level tracker shared across ArchHubIndexerClient instances in the same extension context. */
export const hubIndexerRouteBackoff = createRouteBackoffTracker();
