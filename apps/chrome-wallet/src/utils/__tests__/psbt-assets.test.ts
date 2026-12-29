import { describe, expect, it, vi } from "vitest";
import * as bitcoin from "bitcoinjs-lib";
import type { BtcUtxo } from "../indexer";
import { collectPsbtInputAssets, describePsbtInputRune, hasPsbtInputAssets, withRuneMetadata } from "../psbt-assets";

const txid = (n: number) => "ab".repeat(31) + n.toString(16).padStart(2, "0");
const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet });
for (const n of [1, 2, 3]) psbt.addInput({ hash: txid(n), index: n });

const utxo = (n: number, extra: Record<string, unknown> = {}) => ({ txid: txid(n), vout: n, value: 1000, ...extra }) as BtcUtxo;
const rune = (amount: string, rune_id = "840000:3") => ({ rune_id, spaced_name: "DOG", amount });

describe("collectPsbtInputAssets", () => {
  it("finds nothing on plain inputs or zero balances", () => {
    const assets = collectPsbtInputAssets(psbt, [0, 1], [utxo(1), utxo(2, { runes: [rune("0")], inscriptions: [] })]);
    expect(hasPsbtInputAssets(assets)).toBe(false);
  });

  it("lists inscriptions and sums runes over the signed inputs only", () => {
    const assets = collectPsbtInputAssets(psbt, [0, 1], [
      utxo(1, { txid: txid(1).toUpperCase(), inscriptions: [{ id: "x1" }], runes: [rune("100")] }),
      utxo(2, { runes: [rune("50")], risky_runes: [rune("7")] }),
      utxo(3, { inscriptions: [{ id: "unsigned" }], runes: [rune("9", "1:1")] }),
    ]);
    expect(assets.inscriptions).toEqual(["x1"]);
    expect(assets.runes).toEqual([
      { runeId: "840000:3", name: "DOG", amount: 150n, divisibility: null, pending: false },
      { runeId: "840000:3", name: "DOG", amount: 7n, divisibility: null, pending: true },
    ]);
  });

  it("still lists entries without ids and pending runes it can't read", () => {
    const assets = collectPsbtInputAssets(psbt, [0, 1], [
      utxo(1, { inscriptions: [{}], runes: [{ amount: "5" }] }),
      utxo(2, { risky_runes: [{ rune_id: "1:1" }] }),
    ]);
    expect(assets.inscriptions).toEqual(["Unknown inscription"]);
    expect(assets.runes.map(describePsbtInputRune)).toEqual(["Unknown rune (5 base units)", "1:1 (unconfirmed)"]);
  });

  it.each([
    ["a missing input", [utxo(2)]],
    ["a non-list response", {} as any],
    ["malformed inscriptions", [utxo(1, { inscriptions: { id: "x" } })]],
    ["malformed runes", [utxo(1, { runes: "many" })]],
    ["malformed pending runes", [utxo(1, { risky_runes: true })]],
    ["a numeric rune amount", [utxo(1, { runes: [{ rune_id: "1:1", amount: 5 }] })]],
    ["an empty rune amount", [utxo(1, { runes: [rune("")] })]],
    ["a null rune entry", [utxo(1, { runes: [null] })]],
  ])("refuses %s", (_name, utxos) => {
    expect(() => collectPsbtInputAssets(psbt, [0], utxos as BtcUtxo[])).toThrow(/Could not read/);
  });
});

describe("withRuneMetadata", () => {
  const assets = collectPsbtInputAssets(psbt, [0], [utxo(1, { runes: [{ rune_id: "840000:3", amount: "150000" }] })]);

  it("applies the rune's name and divisibility", async () => {
    const filled = await withRuneMetadata(assets, async () => ({
      balances: [{ rune_id: "840000:3", spaced_name: "DOG", amount: "150000", divisibility: 5 }],
    }));
    expect(describePsbtInputRune(filled.runes[0])).toBe("1.5 DOG");
  });

  it("keeps the runes in base units when details can't be loaded", async () => {
    const kept = await withRuneMetadata(assets, async () => {
      throw new Error("down");
    });
    expect(describePsbtInputRune(kept.runes[0])).toBe("840000:3 (150000 base units)");
  });

  it("loads nothing when there are no runes", async () => {
    const load = vi.fn();
    await withRuneMetadata({ inscriptions: ["x"], runes: [] }, load);
    expect(load).not.toHaveBeenCalled();
  });
});
