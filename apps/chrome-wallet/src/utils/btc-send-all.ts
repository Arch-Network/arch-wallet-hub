import { planBtcFunding } from "@arch-network/wallet-hub-sdk";
import * as bitcoin from "bitcoinjs-lib";
import type { BtcUtxo, IndexerClient } from "./indexer";
import { partitionByProtection } from "./btc-protection";
import { dustThresholdForAddress } from "./btc-dust";
import { requireRecipientAddress } from "./btc-address";
import {
  ensureEccLib,
  networkFromAddress,
  type BuildPsbtResult,
} from "./btc-psbt";

/**
 * "Send everything" (the MAX button on a BTC send).
 *
 * Pay one recipient with no change. Exclude inputs that cost more to
 * spend than they contribute, including the fee for each extra input.
 *
 * Protected UTXOs (inscriptions, runes, pending runes) are left alone,
 * the same as in `selectUtxos`.
 */

export interface SendAllPlan {
  inputs: BtcUtxo[];
  vsize: number;
  totalInputSats: number;
  amountSats: number;
  feeSats: number;
}

function codedError(message: string, code: string, extra: Record<string, unknown> = {}): Error {
  const err = new Error(message);
  Object.assign(err, { code }, extra);
  return err;
}

/** Pure planning step; `buildSendAllPsbt` is the production entry. */
export function planSendAll(utxos: BtcUtxo[], feeRate: number, toAddress: string, network = networkFromAddress(toAddress)): SendAllPlan {
  if (!(feeRate > 0)) throw codedError("Invalid fee rate", "INVALID_FEE_RATE");
  const funds = partitionByProtection(utxos.filter((u) => u.status?.confirmed !== false));
  const { spendable, spendableSats, protectedSats } = funds;

  if (spendable.length === 0) {
    if (protectedSats > 0) {
      throw codedError(
        "All of this address's BTC is locked in inscriptions/runes. Move or sell the protected assets first.",
        "INSUFFICIENT_SPENDABLE_BTC",
        { spendableSats: 0, protectedSats },
      );
    }
    throw codedError("No spendable BTC on this address", "NO_UTXOS");
  }

  ensureEccLib();
  const { selected, totalInput, amountSats, feeSats, vsize } = planBtcFunding(funds, "max", {
    feeRate,
    recipientScriptBytes: bitcoin.address.toOutputScript(toAddress, network).length,
    changeDust: 330, // MAX produces no change.
  });
  const dust = dustThresholdForAddress(toAddress);
  if (amountSats < dust) {
    throw codedError(
      `Your spendable balance (${spendableSats.toLocaleString()} sats) is too small to send at this fee rate: ` +
        `the network fee is ${feeSats.toLocaleString()} sats and the recipient must receive at least ${dust} sats. ` +
        "Pick a slower fee or add more BTC.",
      "SEND_ALL_BELOW_DUST",
      { spendableSats, feeSats, dustSats: dust },
    );
  }

  return { inputs: selected, totalInputSats: totalInput, amountSats, feeSats, vsize };
}

export interface BuildSendAllParams {
  indexer: IndexerClient;
  fromAddress: string;
  toAddress: string;
  feeRate: number;
}

/** Build the unsigned send-everything PSBT. */
export async function buildSendAllPsbt(params: BuildSendAllParams): Promise<BuildPsbtResult> {
  ensureEccLib();
  const { indexer, fromAddress, feeRate } = params;
  const network = networkFromAddress(fromAddress);
  const toAddress = requireRecipientAddress(params.toAddress, network);

  const utxos = await indexer.getBtcAddressUtxos(fromAddress);
  if (!Array.isArray(utxos) || utxos.length === 0) {
    throw codedError("No UTXOs available for this address", "NO_UTXOS");
  }

  const plan = planSendAll(utxos, feeRate, toAddress, network);

  const psbt = new bitcoin.Psbt({ network });
  const fromScript = bitcoin.address.toOutputScript(fromAddress, network);
  for (const utxo of plan.inputs) {
    psbt.addInput({
      hash: utxo.txid,
      index: utxo.vout,
      witnessUtxo: { script: fromScript, value: BigInt(utxo.value) },
    });
  }
  psbt.addOutput({ address: toAddress, value: BigInt(plan.amountSats) });

  return {
    psbt,
    network,
    fromAddress,
    toAddress,
    amountSats: plan.amountSats,
    feeSats: plan.feeSats,
    feeRate,
    changeSats: 0,
    inputCount: plan.inputs.length,
    vsize: plan.vsize,
  };
}
