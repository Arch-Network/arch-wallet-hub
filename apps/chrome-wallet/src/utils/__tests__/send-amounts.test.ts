import { describe, expect, it } from "vitest";
import {
  btcInputToUsd,
  parseArchAmountToLamports,
  parseBtcAmountToSats,
  parseTokenDisplayAmountToRaw,
  rawTokenAmountToInput,
  tryParseArchAmountToLamports,
  tryParseBtcAmountToSats,
  usdInputToBtc,
} from "../send-amounts";

describe("BTC/USD send amount conversion", () => {
  it("converts a USD input to BTC rounded to whole satoshis", () => {
    expect(usdInputToBtc("100", 50_000)).toBe("0.002");
    expect(usdInputToBtc("1", 100_000)).toBe("0.00001");
  });

  it("converts a BTC input to a numeric USD input", () => {
    expect(btcInputToUsd("0.002", 50_000)).toBe("100.00");
    expect(btcInputToUsd("0.000001", 50_000)).toBe("0.0500");
  });

  it("returns an empty conversion when input or price is unavailable", () => {
    expect(usdInputToBtc("", 50_000)).toBe("");
    expect(usdInputToBtc("100", null)).toBe("");
    expect(btcInputToUsd("1", 0)).toBe("");
  });
});

describe("rawTokenAmountToInput", () => {
  it("formats token balances without locale separators", () => {
    expect(rawTokenAmountToInput("100000000", 6)).toBe("100");
    expect(rawTokenAmountToInput("1234500", 6)).toBe("1.2345");
  });

  it("preserves balances larger than Number.MAX_SAFE_INTEGER", () => {
    expect(rawTokenAmountToInput("9007199254740993000", 9)).toBe(
      "9007199254.740993",
    );
  });

  it("supports balances smaller than one whole token", () => {
    expect(rawTokenAmountToInput("1", 8)).toBe("0.00000001");
  });

  it("rejects malformed raw balances", () => {
    expect(rawTokenAmountToInput("1,000", 2)).toBe("");
  });
});

describe("exact send amount parsing", () => {
  it("parses BTC to whole sats without float rounding", () => {
    expect(parseBtcAmountToSats("0.00001234")).toBe(1_234);
    expect(parseBtcAmountToSats("1")).toBe(100_000_000);
    expect(parseBtcAmountToSats(".5")).toBe(50_000_000);
    // 0.29 * 1e8 is 28999999.999999996 as a float.
    expect(parseBtcAmountToSats("0.29")).toBe(29_000_000);
    expect(parseBtcAmountToSats("20999999.99999999")).toBe(2_099_999_999_999_999);
  });

  it("rejects BTC input more precise than a satoshi instead of rounding it", () => {
    expect(() => parseBtcAmountToSats("0.000012345")).toThrow("up to 8 decimal places");
    expect(tryParseBtcAmountToSats("0.000012345")).toBeNull();
  });

  it("rejects malformed, zero and out-of-range BTC input", () => {
    for (const bad of ["", ".", "abc", "1e-5", "-1", "1.2.3", "0", "0.00000000"]) {
      expect(tryParseBtcAmountToSats(bad)).toBeNull();
    }
    expect(tryParseBtcAmountToSats("21000000.00000001")).toBeNull();
  });

  it("parses ARCH to exact lamports, including amounts a double cannot hold", () => {
    expect(parseArchAmountToLamports("0.000000001")).toBe(1n);
    expect(parseArchAmountToLamports("9007199.254740993")).toBe(9_007_199_254_740_993n);
    expect(parseArchAmountToLamports("12345678.123456789")).toBe(12_345_678_123_456_789n);
  });

  it("rejects ARCH input past 9 decimals or above u64", () => {
    expect(() => parseArchAmountToLamports("1.0000000001")).toThrow("up to 9 decimal places");
    expect(tryParseArchAmountToLamports("18446744073.709551616")).toBeNull();
    expect(tryParseArchAmountToLamports("18446744073.709551615")).toBe(18_446_744_073_709_551_615n);
  });

  it("round-trips with rawTokenAmountToInput", () => {
    expect(rawTokenAmountToInput(String(parseBtcAmountToSats("0.0001")), 8)).toBe("0.0001");
    expect(parseTokenDisplayAmountToRaw("12.5", 6)).toBe(12_500_000n);
  });
});
