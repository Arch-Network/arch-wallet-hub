/**
 * Inscriptions and runes on the inputs a dapp-supplied PSBT (SIGN_PSBT)
 * asks this wallet to sign. Some sites spend these on purpose, so they
 * are shown and need an acknowledgement rather than being refused.
 */
import type * as bitcoin from "bitcoinjs-lib";
import { isProtectedUtxo } from "./btc-protection";
import { bytesToHex } from "./hex";
import type { BtcAddressRuneBalance, BtcUtxo } from "./indexer";
import { formatRuneAmount } from "./runes-format";
import { withTimeout } from "./timeout";

export interface PsbtInputRune {
  runeId: string;
  name: string;
  /** Minor units; null when an unconfirmed entry's amount can't be read. */
  amount: bigint | null;
  /** Null when unknown; the amount is then shown in base units. */
  divisibility: number | null;
  pending: boolean;
}

export interface PsbtInputAssets {
  /** Inscription ids. */
  inscriptions: string[];
  /** One entry per rune, summed over the signed inputs. */
  runes: PsbtInputRune[];
}

const RUNE_METADATA_TIMEOUT_MS = 4_000;

function unreadable(): never {
  throw new Error("Could not read the inscriptions and runes on this wallet's Bitcoin outputs.");
}

/** The indexer omits these fields on plain outputs. */
function listOf(value: unknown): any[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) unreadable();
  return value;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function amountOf(value: unknown): bigint | null {
  return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : null;
}

function divisibilityOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 38 ? value : null;
}

export function hasPsbtInputAssets(assets: PsbtInputAssets): boolean {
  return assets.inscriptions.length > 0 || assets.runes.length > 0;
}

/**
 * Collects the protected assets on `inputsToSign`. Throws when an input
 * is missing from `networkUtxos` or its asset fields can't be read.
 */
export function collectPsbtInputAssets(
  psbt: bitcoin.Psbt,
  inputsToSign: readonly number[],
  networkUtxos: readonly BtcUtxo[],
): PsbtInputAssets {
  if (!Array.isArray(networkUtxos)) unreadable();
  const byOutpoint = new Map(networkUtxos.map((u) => [`${u.txid.toLowerCase()}:${u.vout}`, u]));
  const inscriptions: string[] = [];
  const runes = new Map<string, PsbtInputRune>();

  const addRune = (entry: any, pending: boolean, amount: bigint | null) => {
    const runeId = text(entry?.rune_id);
    const name = text(entry?.spaced_name) || runeId || "Unknown rune";
    const key = `${pending}:${runeId || name}`;
    const seen = runes.get(key);
    if (seen) seen.amount = seen.amount === null || amount === null ? null : seen.amount + amount;
    else runes.set(key, { runeId, name, amount, divisibility: divisibilityOf(entry?.divisibility), pending });
  };

  for (const i of inputsToSign) {
    const input = psbt.txInputs[i];
    const utxo = input && byOutpoint.get(`${bytesToHex(Uint8Array.from(input.hash).reverse())}:${input.index}`);
    if (!utxo) unreadable();

    // Checked before isProtectedUtxo, which skips shapes it doesn't know.
    const held = listOf(utxo.inscriptions);
    const confirmed = listOf(utxo.runes).map((entry) => ({ entry, amount: amountOf(entry?.amount) ?? unreadable() }));
    const pending = listOf(utxo.risky_runes).map((entry) => ({ entry, amount: amountOf(entry?.amount) }));

    // The shape of risky_runes isn't specified, so an entry that can't
    // be read is still shown as a pending rune.
    for (const { entry, amount } of pending) if (amount === null) addRune(entry, true, null);
    if (!isProtectedUtxo(utxo)) continue;

    for (const entry of held) inscriptions.push(text(entry) || text(entry?.id) || "Unknown inscription");
    for (const { entry, amount } of confirmed) if (amount > 0n) addRune(entry, false, amount);
    for (const { entry, amount } of pending) if (amount !== null && amount > 0n) addRune(entry, true, amount);
  }
  return { inscriptions, runes: [...runes.values()] };
}

/**
 * Fills in rune names and divisibility, which UTXOs don't carry. Best
 * effort: without them the runes are still listed, in base units.
 */
export async function withRuneMetadata(
  assets: PsbtInputAssets,
  load: () => Promise<{ balances?: BtcAddressRuneBalance[] }>,
): Promise<PsbtInputAssets> {
  if (assets.runes.every((r) => r.divisibility !== null)) return assets;
  try {
    const { balances } = await withTimeout(load(), RUNE_METADATA_TIMEOUT_MS, "Rune details timed out");
    const byId = new Map((balances ?? []).map((b) => [b.rune_id, b]));
    return {
      ...assets,
      runes: assets.runes.map((r) => {
        const known = r.runeId ? byId.get(r.runeId) : undefined;
        if (!known) return r;
        return {
          ...r,
          name: text(known.spaced_name) || r.name,
          divisibility: divisibilityOf(known.divisibility) ?? r.divisibility,
        };
      }),
    };
  } catch {
    return assets;
  }
}

export function describePsbtInputRune(rune: PsbtInputRune): string {
  const label =
    rune.amount === null ? rune.name
    : rune.divisibility === null ? `${rune.name} (${rune.amount} base units)`
    : `${formatRuneAmount(rune.amount.toString(), rune.divisibility)} ${rune.name}`;
  return rune.pending ? `${label} (unconfirmed)` : label;
}
