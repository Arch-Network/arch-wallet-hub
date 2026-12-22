import { afterEach, describe, expect, it, vi } from "vitest";
import { funding } from "../funding-client";
import { fundingErrorText } from "../funding-copy";
import { FundingError } from "../funding-types";

const stub = (sendMessage: () => Promise<unknown>) => vi.stubGlobal("chrome", { runtime: { sendMessage } });

afterEach(() => vi.unstubAllGlobals());

describe("funding client", () => {
  it("returns the worker's answer, and throws its errors", async () => {
    stub(async () => ({ ok: true, value: "0xabc" }));
    expect(await funding.ausdDepositAddress(1, "wallet")).toBe("0xabc");
    stub(async () => ({ ok: false, error: { code: "insufficient_balance", details: { available_units: "5000" } } }));
    await expect(funding.btcStatus()).rejects.toMatchObject({
      code: "insufficient_balance",
      details: { available_units: "5000" },
    });
  });

  it("keeps one function per method, as pages depend on it", () => {
    expect(funding.btcStatus).toBe(funding.btcStatus);
    expect(funding.ausdStatus).toBe(funding.ausdStatus);
    expect(funding.btcStatus).not.toBe(funding.ausdStatus);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("channel closed"))],
    ["answers nothing", () => Promise.resolve(undefined)],
  ])("doesn't call a confirmation failed when the worker %s", async (_, sendMessage) => {
    stub(sendMessage);
    await expect(funding.confirm("id")).rejects.toMatchObject({ code: "outcome_unknown" });
    await expect(funding.btcStatus()).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("funding error text", () => {
  it("names the limits and balances it was given", () => {
    const text = (code: "amount_outside_limits" | "insufficient_balance", details?: Record<string, string>) =>
      fundingErrorText(new FundingError(code, details));
    expect(text("amount_outside_limits", { minimum_sats: "12000", maximum_sats: "200000000" })).toBe(
      "Enter an amount from 0.00012000 BTC to 2.00000000 BTC.",
    );
    expect(text("amount_outside_limits", { minimum_exclusive_sats: "500" })).toBe("Enter more than 0.00000500 BTC.");
    expect(text("insufficient_balance", { available_units: "5000" })).toBe("Your Main account holds 0.00005000 aBTC.");
    expect(text("insufficient_balance")).not.toContain("NaN");
  });
});
