import { describe, expect, it } from "vitest";
import { describeLegacyFunds } from "../legacy-funds";

const KEY = { network: "mainnet" as const, btcAddress: "bc1p", publicKeyHex: "02", archAddress: "arch" };

function indexer(over: Partial<Parameters<typeof describeLegacyFunds>[0]> = {}): Parameters<typeof describeLegacyFunds>[0] {
  return {
    getBtcAddressSummary: async () => ({ value: 0 }),
    getAccountSummary: async () => ({ address: "arch", lamports_balance: 0 }),
    getAccountTokens: async () => ({ tokens: [] }),
    ...over,
  };
}

describe("describeLegacyFunds", () => {
  it("lists BTC, ARCH and tokens left at the previous address", async () => {
    expect(
      await describeLegacyFunds(
        indexer({
          getBtcAddressSummary: async () => ({ value: 150_000 }),
          getAccountSummary: async () => ({ address: "arch", lamports_balance: 5_000_000_000 }),
          getAccountTokens: async () => ({ tokens: [{ mint_address: "a", amount: "3" }, { mint_address: "b", amount: "0" }] }),
        }),
        KEY,
      ),
    ).toEqual(["0.00150000 BTC", expect.stringContaining("ARCH"), "1 token"]);
  });

  it("is empty for an empty address", async () => {
    expect(await describeLegacyFunds(indexer(), KEY)).toEqual([]);
  });

  it("reports what it could read when another read fails", async () => {
    const down = async () => {
      throw new Error("offline");
    };
    expect(
      await describeLegacyFunds(
        indexer({ getAccountSummary: down, getAccountTokens: down, getBtcAddressSummary: async () => ({ value: 1 }) }),
        KEY,
      ),
    ).toEqual(["0.00000001 BTC"]);
  });
});
