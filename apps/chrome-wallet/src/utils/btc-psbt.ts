import { formatBtc } from "./format";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import type { BtcUtxo, IndexerClient } from "./indexer";
import { partitionByProtection } from "./btc-protection";
import { dustThresholdForAddress } from "./btc-dust";
import { requireRecipientAddress } from "./btc-address";

// bitcoinjs-lib v6 needs an ECC backend wired in for taproot helpers.
// `@bitcoinerlab/secp256k1` is a pure-JS implementation that works in
// MV3 service workers (no WASM, no native bindings).
let ecclibInitialized = false;
export function ensureEccLib() {
  if (!ecclibInitialized) {
    bitcoin.initEccLib(ecc);
    ecclibInitialized = true;
  }
}

export interface BuildPsbtParams {
  indexer: IndexerClient;
  fromAddress: string;
  toAddress: string;
  amountSats: number;
  feeRate?: number;
}

export interface BuildPsbtResult {
  psbt: bitcoin.Psbt;
  network: bitcoin.Network;
  fromAddress: string;
  toAddress: string;
  amountSats: number;
  feeSats: number;
  feeRate: number;
  changeSats: number;
  inputCount: number;
}

const MIN_FALLBACK_FEE_RATE = 5;

/**
 * Coin selection for a plain BTC send. Filters out protected UTXOs
 * (inscriptions, runes, risky_runes) BEFORE sorting, so an inscribed
 * 50,000-sat output can never be selected as fee fodder over a plain
 * 10,000-sat output.
 *
 * Two failure modes, distinguishable by error code:
 *   - INSUFFICIENT_SPENDABLE_BTC: spendable subset alone can't cover
 *     target+fee, but protected UTXOs would have. Caller is expected
 *     to surface "you have BTC, but it's locked in inscriptions/runes".
 *   - INSUFFICIENT_BALANCE: total balance (spendable + protected) is
 *     also under target+fee. Plain "not enough BTC" failure.
 *
 * Behavior on legacy / unenriched UTXO lists is unchanged: when no
 * UTXO carries protection metadata, partitionByProtection returns
 * the entire list as spendable and selection proceeds as before.
 */
/** Exported for unit tests; `buildUnsignedPsbt` is the production entry. */
export function selectUtxos(
  utxos: BtcUtxo[],
  targetSats: number,
  feeSats: number
): { selected: BtcUtxo[]; totalInput: number } {
  const { spendable, spendableSats, protectedSats } =
    partitionByProtection(utxos);

  const needed = targetSats + feeSats;
  const sorted = [...spendable].sort((a, b) => b.value - a.value);
  const selected: BtcUtxo[] = [];
  let total = 0;

  for (const utxo of sorted) {
    selected.push(utxo);
    total += utxo.value;
    if (total >= needed) break;
  }

  if (total < needed) {
    // Caller can distinguish the two failure modes by the error code:
    // if some protected UTXOs would have unblocked the send, point
    // the user at their inscriptions / runes specifically.
    if (protectedSats > 0 && spendableSats + protectedSats >= needed) {
      const err = new Error(
        `Not enough spendable BTC: this needs ${formatBtc(needed)} with the fee and you can spend ${formatBtc(spendableSats)}. Another ${formatBtc(protectedSats)} is locked with your inscriptions and runes.`
      );
      (err as any).code = "INSUFFICIENT_SPENDABLE_BTC";
      (err as any).spendableSats = spendableSats;
      (err as any).protectedSats = protectedSats;
      throw err;
    }
    const err = new Error(
      `Not enough BTC: this needs ${formatBtc(needed)} with the fee and you have ${formatBtc(total)}.`
    );
    (err as any).code = "INSUFFICIENT_BALANCE";
    throw err;
  }

  return { selected, totalInput: total };
}

/** Approximate vsize for a P2TR-only tx with `inputCount` inputs and `outputCount` outputs. */
export function estimateTxSize(inputCount: number, outputCount: number): number {
  return 10.5 + inputCount * 57.5 + outputCount * 43;
}

export function networkFromAddress(addr: string): bitcoin.Network {
  const isTestnet = addr.startsWith("tb1") || addr.startsWith("bcrt1");
  return isTestnet ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;
}

/**
 * Build an unsigned BTC PSBT client-side using the Indexer for UTXOs and fee
 * estimates. Mirrors the Hub helper at services/wallet-hub-api/src/routes/btcTransactions.ts
 * so behaviour stays identical to the previous server-built path.
 */
export async function buildUnsignedPsbt(params: BuildPsbtParams): Promise<BuildPsbtResult> {
  ensureEccLib();

  const { indexer, fromAddress, amountSats } = params;
  const network = networkFromAddress(fromAddress);
  const toAddress = requireRecipientAddress(params.toAddress, network);

  const utxos = await indexer.getBtcAddressUtxos(fromAddress);
  if (!Array.isArray(utxos) || utxos.length === 0) {
    const err = new Error("No UTXOs available for this address");
    (err as any).code = "NO_UTXOS";
    throw err;
  }

  let feeRate = params.feeRate;
  if (!feeRate) {
    try {
      const estimates = await indexer.getBtcFeeEstimates();
      feeRate = estimates["6"] ?? estimates["3"] ?? MIN_FALLBACK_FEE_RATE;
    } catch {
      feeRate = MIN_FALLBACK_FEE_RATE;
    }
  }

  // Select until the inputs cover the amount plus the fee for that many
  // inputs. A single 1-input estimate let a send that needs more inputs
  // through with too little left for their fee, so change went negative,
  // was dropped, and the tx paid less than the rate and the reported fee.
  // Selection is a largest-first prefix: a higher fee only adds inputs.
  const feeFor = (inputs: number, outputs: number) => Math.ceil(estimateTxSize(inputs, outputs) * feeRate);
  let inputCount = 1;
  let { selected, totalInput } = selectUtxos(utxos, amountSats, feeFor(inputCount, 1));
  while (selected.length > inputCount) {
    inputCount = selected.length;
    ({ selected, totalInput } = selectUtxos(utxos, amountSats, feeFor(inputCount, 1)));
  }

  // A change output must also pay for itself. Without one, everything
  // above the amount is the fee, and that is what we report.
  const changeDust = dustThresholdForAddress(fromAddress);
  const changeSats = totalInput - amountSats - feeFor(selected.length, 2);
  const hasChange = changeSats > changeDust;
  const actualFee = hasChange ? feeFor(selected.length, 2) : totalInput - amountSats;

  const psbt = new bitcoin.Psbt({ network });

  for (const utxo of selected) {
    psbt.addInput({
      hash: utxo.txid,
      index: utxo.vout,
      witnessUtxo: {
        script: bitcoin.address.toOutputScript(fromAddress, network),
        value: BigInt(utxo.value)
      }
    });
  }

  psbt.addOutput({ address: toAddress, value: BigInt(amountSats) });
  // Change goes back to the sender; dust limit is keyed on the
  // sender's address script type (we own that). Anything below
  // this is non-standard and would prevent the tx from relaying,
  // so we drop the change output and fold it into the fee.
  if (hasChange) {
    psbt.addOutput({ address: fromAddress, value: BigInt(changeSats) });
  }

  return {
    psbt,
    network,
    fromAddress,
    toAddress,
    amountSats,
    feeSats: actualFee,
    feeRate,
    changeSats: hasChange ? changeSats : 0,
    inputCount: selected.length
  };
}

/**
 * Finalize a signed PSBT (base64) and return the raw transaction hex ready for
 * broadcast.
 */
export function finalizeSignedPsbt(signedPsbtBase64: string, network: bitcoin.Network): string {
  ensureEccLib();
  const psbt = bitcoin.Psbt.fromBase64(signedPsbtBase64, { network });
  psbt.finalizeAllInputs();
  return psbt.extractTransaction().toHex();
}
