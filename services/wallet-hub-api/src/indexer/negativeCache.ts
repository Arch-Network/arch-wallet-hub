import { createHash } from "node:crypto";

export interface NegativeCacheEntry {
  upstreamStatus: number;
  message: string;
  expiresAt: number;
}

export interface NegativeCacheHit extends NegativeCacheEntry {
  retryAfterSeconds: number;
}

export interface NegativeCache {
  get(key: string): NegativeCacheHit | null;
  set(key: string, entry: { upstreamStatus: number; message: string }): number;
  delete(key: string): void;
  size(): number;
}

/**
 * Short-lived negative cache for upstream 5xx failures on noisy indexer proxy
 * routes (`/arch/rpc`, `/btc/address/:id/{runes,inscriptions}`).
 *
 * Bounded by `maxEntries` (oldest entry evicted first). Returns remaining
 * whole seconds (`retryAfterSeconds`) so the proxy can answer 502 with an
 * accurate `Retry-After` header without re-hitting a failing upstream.
 */
export function createNegativeCache(opts: {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
}): NegativeCache {
  const entries = new Map<string, NegativeCacheEntry>();
  const now = opts.now ?? Date.now;

  return {
    get(key: string): NegativeCacheHit | null {
      const hit = entries.get(key);
      if (!hit) return null;
      const remainingMs = hit.expiresAt - now();
      if (remainingMs <= 0) {
        entries.delete(key);
        return null;
      }
      return {
        ...hit,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      };
    },

    set(key: string, entry: { upstreamStatus: number; message: string }): number {
      const expiresAt = now() + opts.ttlMs;
      entries.delete(key);
      entries.set(key, {
        upstreamStatus: entry.upstreamStatus,
        message: entry.message,
        expiresAt,
      });
      if (entries.size > opts.maxEntries) {
        entries.delete(entries.keys().next().value!);
      }
      return Math.max(1, Math.ceil(opts.ttlMs / 1000));
    },

    delete(key: string): void {
      entries.delete(key);
    },

    size(): number {
      return entries.size;
    },
  };
}

function stableJson(value: unknown, seen = new WeakSet<object>()): string {
  if (value === undefined) return "null";
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      if (seen.has(val)) return null;
      seen.add(val);
      const record = val as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(record).sort()) sorted[k] = record[k];
      return sorted;
    }
    return val;
  });
}

/**
 * Deterministic fixed-length hash of RPC `params` so the negative cache key
 * separates distinct addresses/pubkeys without storing unbounded request bodies.
 */
export function rpcParamsHash(params: unknown): string {
  return createHash("sha256").update(stableJson(params)).digest("hex").slice(0, 32);
}
