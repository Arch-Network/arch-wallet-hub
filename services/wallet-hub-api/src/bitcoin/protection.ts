/**
 * UTXO protection model (server-side mirror of the wallet's
 * apps/chrome-wallet/src/utils/btc-protection.ts).
 *
 * A BTC output is "protected" when consuming it would destroy a
 * Bitcoin-anchored asset:
 *   - an Ordinal inscription (the inscription burns with the output's
 *     first sat moving to fees or the wrong recipient)
 *   - any confirmed rune balance (`runes`)
 *   - any mempool-pending rune balance (`risky_runes`) that hasn't
 *     finalized yet -- treating these as protected is a deliberate
 *     conservative choice; including them in coin selection would let
 *     a front-runner invalidate the user's send
 *
 * Pure / synchronous so it can be shared by coin selection and tests.
 *
 * Asset data that can't be read counts as protected. A list that simply
 * leaves it out looks the same as plain BTC here, so anything that spends
 * must load its outputs through `loadBtcUtxos`, which checks for that.
 */

export interface BtcUtxoInscription {
  id?: string;
  [k: string]: unknown;
}

/**
 * Rune balance carried by a UTXO. Amount is a decimal string because
 * the underlying value is u128 (Number is unsafe above 2^53); parse
 * with BigInt before arithmetic.
 */
export interface BtcUtxoRune {
  rune_id?: string;
  amount: string;
  [k: string]: unknown;
}

export interface BtcUtxo {
  txid: string;
  vout: number;
  value: number;
  status?: { confirmed: boolean; block_height?: number };

  /** Ordinal inscriptions present on this output (omitted on plain BTC). */
  inscriptions?: BtcUtxoInscription[];

  /** Confirmed rune balances on this output. */
  runes?: BtcUtxoRune[];

  /** Mempool-pending rune balances on this output (treat as protected). */
  risky_runes?: BtcUtxoRune[];

  [k: string]: unknown;
}

/** Absent on plain outputs. Any other shape we don't know counts as one asset. */
function entriesOf(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function inscriptionCount(utxo: BtcUtxo): number {
  return entriesOf(utxo.inscriptions).length;
}

/**
 * Rune entries that hold something, or that can't be read. Only an entry
 * that clearly says zero is skipped: spending an output by mistake loses
 * the runes for good, while keeping one back only delays a send.
 */
function nonZeroRuneCount(runes: unknown): number {
  return entriesOf(runes).filter((entry) => {
    const amount = (entry as { amount?: unknown } | null)?.amount;
    return !(amount === 0 || (typeof amount === "string" && /^0+$/.test(amount)));
  }).length;
}

/**
 * True if the UTXO carries inscriptions, confirmed runes, or
 * mempool-pending runes. Such UTXOs must NOT enter default coin
 * selection.
 */
export function isProtectedUtxo(utxo: BtcUtxo): boolean {
  return (
    inscriptionCount(utxo) > 0 ||
    nonZeroRuneCount(utxo.runes) > 0 ||
    nonZeroRuneCount(utxo.risky_runes) > 0
  );
}

export interface PartitionedUtxos {
  spendable: BtcUtxo[];
  protected_: BtcUtxo[];
  spendableSats: number;
  protectedSats: number;
}

/**
 * Split a UTXO array into spendable vs protected, returning sats sums
 * for each side.
 *
 * Note the field name `protected_` (trailing underscore) -- `protected`
 * is a reserved word in TS strict mode.
 */
export function partitionByProtection(utxos: BtcUtxo[]): PartitionedUtxos {
  const spendable: BtcUtxo[] = [];
  const protected_: BtcUtxo[] = [];
  let spendableSats = 0;
  let protectedSats = 0;
  for (const u of utxos) {
    if (isProtectedUtxo(u)) {
      protected_.push(u);
      protectedSats += u.value;
    } else {
      spendable.push(u);
      spendableSats += u.value;
    }
  }
  return { spendable, protected_, spendableSats, protectedSats };
}
