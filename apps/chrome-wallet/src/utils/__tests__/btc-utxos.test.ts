import { describe, expect, it } from "vitest";
import { loadBtcUtxos } from "../btc-utxos";

const PLAIN = { txid: "aa", vout: 0, value: 1_000 };
const RUNED = { ...PLAIN, txid: "bb", runes: [{ rune_id: "1:1", amount: "5" }] };
const INSCRIBED = { ...PLAIN, txid: "cc", inscriptions: [{ id: "xi0" }] };
const totals = (protected_value: number) => ({ spendable_value: 0, protected_value });
const fails = () => {
  throw new Error("down");
};
const load = (utxos: unknown, summary: unknown, runes: unknown = [], inscriptions: unknown = []) =>
  loadBtcUtxos(
    {
      getBtcAddressUtxos: async () => (typeof utxos === "function" ? utxos() : utxos),
      getBtcAddressSummary: async () => (typeof summary === "function" ? summary() : summary),
      getBtcAddressRunes: async () => (typeof runes === "function" ? runes() : { balances: runes }),
      getBtcAddressInscriptions: async () => (typeof inscriptions === "function" ? inscriptions() : { inscriptions }),
    } as never,
    "addr",
  );
const REFUSED = { code: "ASSET_DATA_UNAVAILABLE" };

describe("loadBtcUtxos", () => {
  it("accepts outputs that account for the protected total", async () => {
    await expect(load([PLAIN], totals(0))).resolves.toEqual([PLAIN]);
    await expect(load([PLAIN, RUNED], totals(1_000))).resolves.toHaveLength(2);
    // The list can be a block ahead of the total.
    await expect(load([RUNED, INSCRIBED], totals(1_000))).resolves.toHaveLength(2);
  });

  it("refuses when the total says more is protected than the outputs show", async () => {
    await expect(load([PLAIN], totals(546))).rejects.toMatchObject(REFUSED);
    await expect(load([PLAIN, RUNED], totals(1_546))).rejects.toMatchObject(REFUSED);
  });

  it.each([["has no totals", {}], ["has only one of them", { spendable_value: 5 }], ["can not be loaded", fails]])(
    "checks the holdings when the summary %s",
    async (_name, summary) => {
      await expect(load([PLAIN], summary)).resolves.toHaveLength(1);
      await expect(load([PLAIN, RUNED], summary, [{ rune_id: "1:1", amount: "5" }])).resolves.toHaveLength(2);
      await expect(load([PLAIN], summary, [{ rune_id: "1:1", amount: "0" }])).resolves.toHaveLength(1);
      await expect(load([PLAIN], summary, [{ rune_id: "1:1", amount: "5" }])).rejects.toMatchObject(REFUSED);
      await expect(load([PLAIN], summary, [], [{ id: "xi0" }])).rejects.toMatchObject(REFUSED);
      await expect(load([PLAIN], summary, fails)).rejects.toMatchObject(REFUSED);
      await expect(load([PLAIN], summary, [], "none")).rejects.toMatchObject(REFUSED);
    },
  );

  it("refuses a response that is not a list", async () => {
    await expect(load({}, totals(0))).rejects.toMatchObject(REFUSED);
  });

  it("passes on an empty list and a failed request", async () => {
    await expect(load([], fails)).resolves.toEqual([]);
    await expect(load(fails, totals(0))).rejects.toThrow("down");
  });
});
