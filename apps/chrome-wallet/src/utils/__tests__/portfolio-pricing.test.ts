import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { MAINNET_CONFIG } from "@arch/swap-engine";

import { listKnownTokens } from "../known-tokens";
import { valuatePortfolio } from "../prices";
import { displayAmountUsd, usdPerUnitForMint, usdPerUnitForSymbol } from "../token-usd";

/**
 * Regression tests for wrapped-BTC valuation.
 *
 * aBTC is an APL token, so it used to fall into the "no price feed"
 * bucket and contribute $0 to the portfolio hero — a wallet holding
 * $10 of aBTC and $2 of native sats reported a $2 portfolio. aBTC is
 * wrapped Bitcoin, so it has to be valued at the BTC rate.
 */

const BTC_USD = 63_000;
const PRICES = { btcUsd: BTC_USD, shares: {} };

function hexToBase58(hex: string): string {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bs58.encode(bytes);
}

const ABTC_MINT_HEX = MAINNET_CONFIG.tokens.BTC!.mint;
const ABTC_MINT = hexToBase58(ABTC_MINT_HEX);
const UNKNOWN_MINT = hexToBase58("11".repeat(32));

describe("APL token pricing", () => {
  describe("usdPerUnitForMint", () => {
    it("prices the mainnet aBTC mint at the BTC rate", () => {
      expect(usdPerUnitForMint(ABTC_MINT, "mainnet", PRICES)).toBe(BTC_USD);
      expect(usdPerUnitForMint(ABTC_MINT_HEX, "mainnet", PRICES)).toBe(BTC_USD);
    });

    it("returns null for mints outside the registry", () => {
      expect(usdPerUnitForMint(UNKNOWN_MINT, "mainnet", PRICES)).toBeNull();
    });

    it("holds dollar-pegged assets at $1", () => {
      expect(usdPerUnitForSymbol("USDT", BTC_USD)).toBe(1);
    });

    it("values a typed aBTC amount at the BTC rate", () => {
      expect(displayAmountUsd("0.00015891", BTC_USD)).toBeCloseTo(10.01133, 4);
      expect(displayAmountUsd("0.001", usdPerUnitForMint(ABTC_MINT, "mainnet", PRICES))).toBe(63);
    });

    it("hides the fiat hint until the typed amount is a positive decimal", () => {
      expect(displayAmountUsd("", BTC_USD)).toBeNull();
      expect(displayAmountUsd("0.", BTC_USD)).toBeNull();
      expect(displayAmountUsd("0", BTC_USD)).toBeNull();
      expect(displayAmountUsd("0.001", null)).toBeNull();
    });

    it("prices nothing when no BTC price is available", () => {
      // Testnet holds `btcUsd` at null on purpose so test coins never
      // get annotated with real-world dollars — including stablecoins.
      expect(usdPerUnitForMint(ABTC_MINT, "mainnet", { btcUsd: null, shares: {} })).toBeNull();
      expect(usdPerUnitForSymbol("USDT", null)).toBeNull();
    });
  });

  describe("valuatePortfolio", () => {
    const mainnet = "mainnet" as const;

    it("counts an aBTC balance toward the portfolio total", () => {
      // The reported wallet: 0.00003368 native BTC + 0.00015891 aBTC.
      const tokens = [{ mint: ABTC_MINT, rawAmount: 15891, decimals: 8 }];
      const v = valuatePortfolio({ btcSats: 3368, network: mainnet, tokens }, PRICES);
      expect(v.totalUsd).toBeCloseTo(12.13, 2);
      expect(v).toMatchObject({ btcPriced: true, unpricedTokens: 0 });
    });

    it("counts primeUSD at its share value", () => {
      const primeUsd = listKnownTokens(mainnet).find((t) => t.symbol === "primeUSD")!;
      const tokens = [{ mint: primeUsd.mintBase58, rawAmount: "100000000", decimals: 6 }];
      const shares = { [primeUsd.mintHex]: 1.01064 };
      expect(valuatePortfolio({ btcSats: 0, network: mainnet, tokens }, { btcUsd: BTC_USD, shares }).totalUsd).toBeCloseTo(101.064, 3);
      // No share value: missing from the total and said so, not taken as $1.
      expect(valuatePortfolio({ btcSats: 0, network: mainnet, tokens }, PRICES)).toMatchObject({ totalUsd: 0, unpricedTokens: 1 });
    });

    it("reports tokens it can't price instead of valuing them at zero", () => {
      const tokens = [{ mint: UNKNOWN_MINT, rawAmount: 5_000_000, decimals: 6 }];
      expect(valuatePortfolio({ btcSats: 0, network: mainnet, tokens }, PRICES)).toEqual({
        totalUsd: 0,
        btcPriced: true,
        unpricedTokens: 1,
      });
    });

    it("prices nothing without a BTC price", () => {
      const tokens = [{ mint: ABTC_MINT, rawAmount: 15891, decimals: 8 }];
      expect(valuatePortfolio({ btcSats: 5, network: mainnet, tokens }, { btcUsd: null, shares: {} })).toEqual({
        totalUsd: 0,
        btcPriced: false,
        unpricedTokens: 1,
      });
    });
  });
});
