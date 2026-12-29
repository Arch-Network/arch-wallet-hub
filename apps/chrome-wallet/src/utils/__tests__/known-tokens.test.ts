import { describe, it, expect } from "vitest";
import bs58 from "bs58";
import { MAINNET_CONFIG, TESTNET_CONFIG } from "@arch/swap-engine";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listKnownTokens, lookupKnownToken, TOKEN_MARKS } from "../known-tokens";
import { usdPerUnitForMint } from "../token-usd";

/**
 * Regression tests for the registry's mint-keyed lookup.
 *
 * The Swap balance loader matches the user's APL token rows against
 * the engine's swappable mints by going through `lookupKnownToken`.
 * Earlier we matched by `symbol` instead — that silently dropped the
 * BTC balance the moment we added the display override
 * BTC → "aBTC", because the registry returned `symbol: "aBTC"` while
 * the engine's `availableSymbols` still contained `"BTC"`.
 *
 * The contract these tests pin down:
 *
 *   1. `lookupKnownToken` accepts both hex AND base58 mints.
 *   2. The returned meta's `mintHex` matches the engine's `mint`
 *      verbatim (lowercased), so callers can route by mint.
 *   3. The display override is applied — the meta's `symbol` is the
 *      override, not the engine's routing key.
 */

function hexToBase58(hex: string): string {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bs58.encode(bytes);
}

describe("known-tokens registry", () => {
  const btc = TESTNET_CONFIG.tokens.BTC;
  const usdc = TESTNET_CONFIG.tokens.USDC;
  if (!btc || !usdc) throw new Error("Engine testnet config missing BTC/USDC");

  it("resolves the testnet BTC mint by hex", () => {
    const hit = lookupKnownToken(btc.mint, "testnet4");
    expect(hit).not.toBeNull();
    expect(hit!.mintHex).toBe(btc.mint.toLowerCase());
  });

  it("resolves the testnet BTC mint by base58", () => {
    const base58 = hexToBase58(btc.mint);
    const hit = lookupKnownToken(base58, "testnet4");
    expect(hit).not.toBeNull();
    expect(hit!.mintHex).toBe(btc.mint.toLowerCase());
    expect(hit!.mintBase58).toBe(base58);
  });

  it("applies the aBTC display override to the BTC entry", () => {
    // Pinned because the Dashboard portfolio + Swap UI labels read
    // off this field. Dropping the override would surface generic
    // "Bitcoin" everywhere and confuse holders of native sats.
    const hit = lookupKnownToken(btc.mint, "testnet4")!;
    expect(hit.symbol).toBe("aBTC");
    expect(hit.name).toBe("Arch Bitcoin");
  });

  it("applies the aUSD display override to the USDC entry", () => {
    const hit = lookupKnownToken(usdc.mint, "testnet4")!;
    expect(hit.symbol).toBe("aUSD");
    expect(hit.name).toBe("Arch USD");
  });

  it("returns null for an unknown mint", () => {
    expect(
      lookupKnownToken(
        "0000000000000000000000000000000000000000000000000000000000000000",
        "testnet4",
      ),
    ).toBeNull();
  });

  it("gives its main tokens Arch Prime's marks, and ships them", () => {
    for (const network of ["mainnet", "testnet4"] as const) {
      // The bridged coins have no mark here yet; the wallet draws their initial.
      const tokens = listKnownTokens(network).filter((t) => t.icon);
      expect(new Set(tokens.map((t) => t.symbol))).toEqual(
        new Set(["aBTC", "aUSD", "primeBTC", "primeUSD"]),
      );
      expect(tokens.find((token) => token.symbol === "aBTC")!.icon).not.toBe(TOKEN_MARKS.btc);
      for (const token of tokens) {
        expect(token.icon).toMatch(/^\/tokens\/.+\.svg$/);
        expect(existsSync(join(process.cwd(), "public", token.icon!))).toBe(true);
      }
    }
  });

  it("names the coins bridged to Mainnet without giving them a price", () => {
    const coins = listKnownTokens("mainnet").filter((t) => !t.icon);
    expect(coins).toHaveLength(15);
    expect(new Set(coins.map((t) => t.symbol)).size).toBe(15);
    for (const coin of coins) {
      expect(coin).toMatchObject({ engineSymbol: null, shareOf: null });
      expect(usdPerUnitForMint(coin.mintBase58, "mainnet", { btcUsd: 60_000, shares: {} })).toBeNull();
    }
    expect(listKnownTokens("testnet4").every((t) => t.icon)).toBe(true);
  });

  it("prices a Prime vault share at its vault's value, never at $1 or 1 BTC", () => {
    const [primeBtc, primeUsd] = ["primeBTC", "primeUSD"].map((s) => listKnownTokens("mainnet").find((t) => t.symbol === s)!);
    const shares = { [primeBtc!.mintHex]: 1.02, [primeUsd!.mintHex]: 1.01064 };
    expect(usdPerUnitForMint(primeUsd!.mintBase58, "mainnet", { btcUsd: 60_000, shares })).toBeCloseTo(1.01064, 6);
    expect(usdPerUnitForMint(primeBtc!.mintBase58, "mainnet", { btcUsd: 60_000, shares })).toBeCloseTo(61_200, 6);
    expect(usdPerUnitForMint(primeUsd!.mintBase58, "mainnet", { btcUsd: 60_000, shares: {} })).toBeNull();
    expect(usdPerUnitForMint(primeUsd!.mintBase58, "mainnet", { btcUsd: null, shares })).toBeNull();
    expect(usdPerUnitForMint(MAINNET_CONFIG.tokens.USDT!.mint, "mainnet", { btcUsd: 60_000, shares: {} })).toBe(1);
  });
});
