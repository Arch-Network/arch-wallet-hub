/**
 * What one primeBTC is worth in BTC, and one primeUSD in dollars. A vault
 * share is worth its vault's assets divided by its shares, so it drifts away
 * from 1. Arch Prime publishes the figure; this asks for no account data.
 */
import { ARCH_PRIME_API_BASE_URL } from "../prime/types";

const URL = `${ARCH_PRIME_API_BASE_URL}/api/analytics/v1/vaults`;
const STORAGE_KEY = "arch_wallet_prime_share_values";
const TTL_MS = 5 * 60 * 1000;
/** Share values move slowly, so an old one beats none for a while. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 8_000;

/** Assets per whole share, by lowercase hex share mint. */
export type ShareValues = Record<string, number>;

interface Cached {
  values: ShareValues;
  fetchedAt: number;
}

export function parseShareValues(body: unknown): ShareValues {
  const vaults = (body as { vaults?: unknown } | null)?.vaults;
  const values: ShareValues = {};
  for (const vault of Array.isArray(vaults) ? vaults : []) {
    const mint = typeof vault?.share_mint === "string" ? vault.share_mint.toLowerCase() : "";
    const value = typeof vault?.nav_per_share === "string" ? Number(vault.nav_per_share) : NaN;
    if (/^[0-9a-f]{64}$/.test(mint) && Number.isFinite(value) && value > 0) values[mint] = value;
  }
  return values;
}

async function readCache(): Promise<Cached | null> {
  try {
    const cached = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as Cached | undefined;
    return cached?.values && typeof cached.fetchedAt === "number" ? cached : null;
  } catch {
    return null;
  }
}

let inflight: Promise<ShareValues | null> | null = null;

/** Mainnet share values; empty when Arch Prime can't be reached and nothing recent is stored. */
export async function getPrimeShareValues(): Promise<ShareValues> {
  const cached = await readCache();
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached && age < TTL_MS) return cached.values;

  inflight ??= (async () => {
    try {
      // No cookies: they would pick the network the user last opened in Arch Prime.
      const res = await fetch(URL, { credentials: "omit", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return null;
      const values = parseShareValues(await res.json());
      if (Object.keys(values).length === 0) return null;
      await chrome.storage.local
        .set({ [STORAGE_KEY]: { values, fetchedAt: Date.now() } satisfies Cached })
        .catch(() => {});
      return values;
    } catch {
      return null;
    } finally {
      inflight = null;
    }
  })();
  return (await inflight) ?? (cached && age < MAX_AGE_MS ? cached.values : {});
}
