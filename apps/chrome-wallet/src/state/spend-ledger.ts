/**
 * What each site has spent in the last 24 hours, for its daily spend caps.
 *
 * Service worker only: the ledger is part of the encrypted state, and
 * `wallet-vault.ts` changes it under the keystore lock. Pages can't read
 * it, and only ask for a request to be checked against it.
 *
 * It keeps no recipients or txids: it is a quota counter, not a history.
 */
import type { SpendAsset } from "../utils/spend-decision";
import type { NetworkId } from "./types";

const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Entries this old can't belong to a pending request any more, so they are summed per hour. */
const HOUR_MS = 60 * 60 * 1000;

/** Where builds up to 0.10.3 kept the log, unencrypted and written by the Approve page. */
const LEGACY_LOG_KEY = "arch_wallet_spend_log";
const LEGACY_INCOMPLETE_UNTIL_KEY = "arch_wallet_spend_log_incomplete_until";

export interface SpendKey {
  origin: string;
  asset: SpendAsset;
  /** Mainnet and testnet are counted separately. */
  network: NetworkId;
}

export interface SpendEntry extends SpendKey {
  /** Lamports or sats, as a decimal string: lamports can exceed MAX_SAFE_INTEGER. */
  amount: string;
  /** Unix ms. */
  ts: number;
  /** The request this was approved for. Approving that request again doesn't count it twice. */
  requestId?: string;
  /** The claim (pending-requests.ts) that last approved it, and the only one that may refund it. */
  claimId?: string;
}

export interface SpendLedger {
  entries: SpendEntry[];
  /** Unix ms until which spends lost to a damaged log could still count. */
  incompleteUntil?: number;
}

function isSpendEntry(x: unknown): x is SpendEntry {
  const e = x as SpendEntry | null;
  return (
    !!e &&
    typeof e === "object" &&
    typeof e.origin === "string" &&
    (e.asset === "arch" || e.asset === "btc") &&
    typeof e.network === "string" &&
    typeof e.amount === "string" &&
    /^\d+$/.test(e.amount) &&
    Number.isFinite(e.ts)
  );
}

/**
 * `stored` as a ledger. One that can't be read says nothing about what was
 * spent, so it is replaced by an empty one that stays untrusted until
 * everything the old one could have held has expired.
 */
export function readLedger(stored: unknown, now: number): SpendLedger {
  const ledger = (stored ?? { entries: [] }) as SpendLedger;
  const readable =
    typeof ledger === "object" &&
    Array.isArray(ledger.entries) &&
    ledger.entries.every(isSpendEntry) &&
    (ledger.incompleteUntil === undefined || Number.isFinite(ledger.incompleteUntil));
  return readable ? ledger : { entries: [], incompleteUntil: now + WINDOW_MS };
}

/** Spent in the last 24 hours, or null while that can't be known. Callers must refuse then. */
export function recentSpend(ledger: SpendLedger, key: SpendKey, now: number): bigint | null {
  if (now < (ledger.incompleteUntil ?? 0)) return null;
  return ledger.entries
    .filter((e) => sameKey(e, key) && e.ts > now - WINDOW_MS)
    .reduce((total, e) => total + BigInt(e.amount), 0n);
}

/** Whether this spend of this request is in the ledger already. */
export function isCounted(ledger: SpendLedger, entry: SpendEntry): boolean {
  return ledger.entries.some((e) => isSameSpend(e, entry));
}

/**
 * Add `entry`, or renew it when it's counted already. Drops what has
 * expired; nothing recent is ever dropped to save space.
 */
export function addSpend(ledger: SpendLedger, entry: SpendEntry): SpendLedger {
  const now = entry.ts;
  const kept: SpendEntry[] = [];
  const hourly = new Map<string, SpendEntry>();
  for (const e of ledger.entries) {
    if (e.ts <= now - WINDOW_MS || isSameSpend(e, entry)) continue;
    if (e.ts > now - HOUR_MS) {
      kept.push(e);
      continue;
    }
    const { origin, asset, network, amount, ts } = e;
    const id = JSON.stringify([origin, asset, network, Math.floor(ts / HOUR_MS)]);
    const sum = hourly.get(id);
    hourly.set(id, {
      origin,
      asset,
      network,
      amount: (BigInt(sum?.amount ?? 0) + BigInt(amount)).toString(),
      ts: Math.max(sum?.ts ?? 0, ts),
    });
  }
  return { ...ledger, entries: [...hourly.values(), ...kept, entry] };
}

export function refundClaim(ledger: SpendLedger, claimId: string): SpendLedger {
  return { ...ledger, entries: ledger.entries.filter((e) => e.claimId !== claimId) };
}

function isSameSpend(a: SpendEntry, b: SpendEntry): boolean {
  return a.requestId !== undefined && a.requestId === b.requestId && a.amount === b.amount && sameKey(a, b);
}

function sameKey(a: SpendKey, b: SpendKey): boolean {
  return a.origin === b.origin && a.asset === b.asset && a.network === b.network;
}

/** The log an older build left behind, to start the encrypted ledger from. */
export async function readLegacyLedger(now: number): Promise<SpendLedger> {
  const stored = await chrome.storage.local.get([LEGACY_LOG_KEY, LEGACY_INCOMPLETE_UNTIL_KEY]);
  const entries = stored[LEGACY_LOG_KEY];
  return readLedger(
    { entries: entries === undefined ? [] : entries, incompleteUntil: stored[LEGACY_INCOMPLETE_UNTIL_KEY] },
    now,
  );
}

export async function removeLegacyLedger(): Promise<void> {
  await chrome.storage.local.remove([LEGACY_LOG_KEY, LEGACY_INCOMPLETE_UNTIL_KEY]);
}
