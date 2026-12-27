import { describe, expect, it } from "vitest";
import { buildSendAllPsbt, planSendAll } from "../btc-send-all";
import { estimateTxSize } from "../btc-psbt";
import type { BtcUtxo, IndexerClient } from "../indexer";

// BIP-350 testnet P2TR vector (dust 330), used as sender and recipient.
const ADDR = "tb1pqqqqp399et2xygdj5xreqhjjvcmzhxw4aywxecjdzew6hylgvsesf3hn0c";

const plain = (value: number, txid: string): BtcUtxo => ({ txid: txid.repeat(64).slice(0, 64), vout: 0, value });
const inscribed = (value: number, txid: string): BtcUtxo => ({
  ...plain(value, txid),
  inscriptions: [{ id: `${txid}i0` }],
});

function indexerWith(utxos: BtcUtxo[]): IndexerClient {
  return {
    getBtcAddressUtxos: async () => utxos,
    getBtcFeeEstimates: async () => ({}),
  } as unknown as IndexerClient;
}

describe("planSendAll", () => {
  it("spends every spendable UTXO and pays total minus the 1-output fee", () => {
    const utxos = [plain(60_000, "a"), plain(40_000, "b"), plain(5_000, "c")];
    const plan = planSendAll(utxos, 10, ADDR);
    const fee = Math.ceil(estimateTxSize(3, 1) * 10);
    expect(plan.inputs).toHaveLength(3);
    expect(plan.feeSats).toBe(fee);
    expect(plan.amountSats).toBe(105_000 - fee);
    expect(plan.amountSats + plan.feeSats).toBe(plan.totalInputSats);
  });

  it("skips unconfirmed and uneconomic inputs", () => {
    const plan = planSendAll([plain(20_000, "a"), plain(1, "b"),
      { ...plain(40_000, "c"), status: { confirmed: false } }], 10, ADDR);
    expect(plan.inputs.map((input) => input.value)).toEqual([20_000]);
    expect(plan.amountSats).toBe(18_890);
  });

  it("recomputes the amount for a different fee rate", () => {
    const utxos = [plain(100_000, "a")];
    const slow = planSendAll(utxos, 2, ADDR);
    const fast = planSendAll(utxos, 30, ADDR);
    expect(fast.feeSats).toBeGreaterThan(slow.feeSats);
    expect(fast.amountSats).toBe(100_000 - fast.feeSats);
    expect(slow.amountSats).toBe(100_000 - slow.feeSats);
  });

  it("leaves inscription/rune UTXOs alone", () => {
    const utxos = [plain(20_000, "a"), inscribed(50_000, "b")];
    const plan = planSendAll(utxos, 5, ADDR);
    expect(plan.inputs.map((u) => u.value)).toEqual([20_000]);
    expect(plan.totalInputSats).toBe(20_000);
  });

  it("refuses with a clear message when the remainder would be dust", () => {
    // 1 input, 1 output at 10 sat/vB = 1,110 sats; 1,400 leaves 290 < 330.
    expect(() => planSendAll([plain(1_400, "a")], 10, ADDR)).toThrow(
      expect.objectContaining({ code: "SEND_ALL_BELOW_DUST", message: expect.stringMatching(/too small to send/) }),
    );
  });

  it("allows a remainder exactly at the dust limit", () => {
    const fee = Math.ceil(estimateTxSize(1, 1) * 10);
    expect(planSendAll([plain(fee + 330, "a")], 10, ADDR).amountSats).toBe(330);
  });

  it("explains when everything is locked in protected UTXOs", () => {
    expect(() => planSendAll([inscribed(50_000, "a")], 5, ADDR)).toThrow(
      expect.objectContaining({ code: "INSUFFICIENT_SPENDABLE_BTC" }),
    );
  });
});

describe("buildSendAllPsbt", () => {
  it("builds a single-output PSBT with no change whose implied fee is the reported fee", async () => {
    const utxos = [plain(60_000, "a"), plain(40_000, "b"), inscribed(9_000, "c")];
    const built = await buildSendAllPsbt({ indexer: indexerWith(utxos), fromAddress: ADDR, toAddress: ADDR, feeRate: 12 });

    expect(built.psbt.txOutputs).toHaveLength(1);
    expect(built.changeSats).toBe(0);
    expect(built.inputCount).toBe(2);
    const inputs = built.psbt.data.inputs.reduce((s, i) => s + i.witnessUtxo!.value, 0n);
    const outputs = built.psbt.txOutputs.reduce((s, o) => s + o.value, 0n);
    expect(Number(inputs)).toBe(100_000);
    expect(Number(outputs)).toBe(built.amountSats);
    expect(Number(inputs - outputs)).toBe(built.feeSats);
    expect(built.feeSats).toBe(Math.ceil(estimateTxSize(2, 1)) * 12);
  });

  it("fails when the address has no UTXOs", async () => {
    await expect(
      buildSendAllPsbt({ indexer: indexerWith([]), fromAddress: ADDR, toAddress: ADDR, feeRate: 5 }),
    ).rejects.toMatchObject({ code: "NO_UTXOS" });
  });
});
