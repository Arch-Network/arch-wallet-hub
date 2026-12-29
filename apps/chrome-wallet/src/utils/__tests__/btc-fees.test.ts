/** Every builder pays, and reports, at least the chosen rate however many inputs it needs. */
import { describe, expect, it } from "vitest";
import type * as bitcoin from "bitcoinjs-lib";
import { buildUnsignedPsbt } from "../btc-psbt";
import { buildUnsignedInscriptionPsbt } from "../inscription-psbt";
import { buildUnsignedRunePsbt } from "../rune-psbt";
import type { BtcUtxo } from "../indexer";

const ADDR = "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m";
const utxo = (n: number, value: number, extra: object = {}): BtcUtxo => ({
  txid: n.toString(16).padStart(2, "0").repeat(32), vout: 0, value, ...extra,
});
const coins = (count: number, value: number) => Array.from({ length: count }, (_, i) => utxo(i + 1, value));
const base = (utxos: BtcUtxo[], feeRate: number) => ({
  indexer: {
    getBtcAddressUtxos: async () => utxos,
    getBtcAddressSummary: async () => ({ spendable_value: 0, protected_value: 0 }),
  } as any,
  fromAddress: ADDR,
  toAddress: ADDR,
  feeRate,
});

function paid(psbt: bitcoin.Psbt): { fee: number; rate: number } {
  const inputs = psbt.data.inputs.reduce((sum, i) => sum + i.witnessUtxo!.value, 0n);
  const fee = Number(psbt.txOutputs.reduce((left, o) => left - o.value, inputs));
  const outputs = psbt.txOutputs.reduce((sum, o) => sum + 9 + o.script.length, 0);
  return { fee, rate: fee / (10.5 + psbt.inputCount * 57.5 + outputs) };
}

describe("BTC sends", () => {
  it.each([
    ["one input", coins(1, 100_000), 40_000],
    ["many inputs", coins(20, 10_000), 99_000],
    ["change too small to return", coins(1, 41_000), 40_000],
  ])("pay the chosen rate with %s", async (_name, utxos, amountSats) => {
    const built = await buildUnsignedPsbt({ ...base(utxos, 5), amountSats });
    const { fee, rate } = paid(built.psbt);
    expect(rate).toBeGreaterThanOrEqual(5);
    expect(rate).toBeLessThan(10);
    expect(built.feeSats).toBe(fee);
  });

  it("refuse when the fee for every input isn't covered", async () => {
    await expect(buildUnsignedPsbt({ ...base(coins(10, 10_000), 5), amountSats: 99_000 })).rejects.toMatchObject({
      code: "INSUFFICIENT_BALANCE",
    });
  });

  it("count each input's fee in what is missing", async () => {
    const utxos = [...coins(10, 10_000), utxo(50, 50_000, { inscriptions: [{ id: "x" }] })];
    await expect(buildUnsignedPsbt({ ...base(utxos, 5), amountSats: 99_000 })).rejects.toMatchObject({
      code: "INSUFFICIENT_SPENDABLE_BTC",
    });
  });
});

describe("rune and inscription sends", () => {
  it.each([[600], [900], [1_500]])("pay the chosen rate from %i-sat coins", async (value) => {
    const small = coins(60, value);
    const inscription = await buildUnsignedInscriptionPsbt({
      ...base([utxo(90, 10_000, { inscriptions: [{ id: "x" }] }), ...small], 5),
      inscriptionId: "x",
    });
    const rune = await buildUnsignedRunePsbt({
      ...base([utxo(91, 546, { runes: [{ rune_id: "1:1", amount: "9" }] }), ...small], 5),
      runeId: "1:1",
      amount: 4n,
    });
    for (const built of [inscription, rune]) {
      const { fee, rate } = paid(built.psbt);
      expect(rate).toBeGreaterThanOrEqual(4.95);
      expect(built.feeSats).toBe(fee);
    }
  });
});
