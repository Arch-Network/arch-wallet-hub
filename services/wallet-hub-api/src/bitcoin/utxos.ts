/**
 * Mirrors apps/chrome-wallet/src/utils/btc-utxos.ts.
 *
 * The one way to load an address's outputs before spending any of them.
 *
 * The indexer leaves the inscription and rune fields off plain outputs, and
 * also when it hasn't worked them out yet. The two look the same, and a send
 * would then spend someone's inscriptions as ordinary BTC. So the list is
 * checked against what the same indexer says about the whole address, and
 * nothing is spent when they disagree or neither can be read.
 */
import { partitionByProtection } from "./protection.js";
import type { BtcUtxo } from "./protection.js";
import type { IndexerClient } from "../indexer/client.js";

type AssetIndexer = Pick<IndexerClient, "getBtcAddressUtxos" | "getBtcAddressSummary" | "getBtcAddressRunes" | "getBtcAddressInscriptions">;

export class AssetDataUnavailableError extends Error {
  code = "ASSET_DATA_UNAVAILABLE" as const;
  constructor() {
    super("Could not confirm which outputs hold inscriptions or runes, so no transaction was built. Try again in a few minutes.");
    this.name = "AssetDataUnavailableError";
  }
}

export async function loadBtcUtxos(indexer: AssetIndexer, address: string): Promise<BtcUtxo[]> {
  // Settled together, so a failed summary can't outlive a failed list.
  const [listed, summary] = await Promise.allSettled([
    indexer.getBtcAddressUtxos(address),
    indexer.getBtcAddressSummary(address),
  ]);
  if (listed.status === "rejected") throw listed.reason;
  const utxos = listed.value as BtcUtxo[];
  if (!Array.isArray(utxos)) throw new AssetDataUnavailableError();
  if (utxos.length === 0) return utxos;

  const totals = (summary.status === "fulfilled" ? summary.value : null) as Record<string, unknown> | null;
  const confirmed =
    typeof totals?.spendable_value === "number" && typeof totals.protected_value === "number"
      ? partitionByProtection(utxos).protectedSats >= totals.protected_value
      : await holdingsAreListed(indexer, address, utxos);
  if (!confirmed) throw new AssetDataUnavailableError();
  return utxos;
}

/** Without totals: every rune and inscription the address holds must be on one of `utxos`. */
async function holdingsAreListed(indexer: AssetIndexer, address: string, utxos: BtcUtxo[]): Promise<boolean> {
  try {
    const [runes, inscriptions] = (await Promise.all([
      indexer.getBtcAddressRunes(address),
      indexer.getBtcAddressInscriptions(address),
    ])) as [{ balances?: unknown } | null, { inscriptions?: unknown } | null];
    if (!Array.isArray(runes?.balances) || !Array.isArray(inscriptions?.inscriptions)) return false;
    const listed = new Set<unknown>();
    for (const utxo of utxos) {
      for (const rune of [utxo.runes ?? [], utxo.risky_runes ?? []].flat()) listed.add(rune?.rune_id);
      for (const inscription of [utxo.inscriptions ?? []].flat()) listed.add(inscription?.id);
    }
    return (
      runes.balances.every((held) => /^0+$/.test(String(held?.amount)) || listed.has(held?.rune_id)) &&
      inscriptions.inscriptions.every((held) => listed.has(held?.id))
    );
  } catch {
    return false;
  }
}
