import { describe, expect, it } from "vitest";
import { formatAmountText } from "../format";

describe("formatAmountText", () => {
  it.each([
    ["0.05000000", "0.05"],
    ["1250.0000", "1,250"],
    ["1234567.891", "1,234,567.891"],
    ["12,500.10", "12,500.1"],
    ["0.00000000", "0"],
    ["-0.01150000", "-0.0115"],
    ["+1500", "+1,500"],
  ])("%s reads as %s", (text, shown) => {
    expect(formatAmountText(text)).toBe(shown);
  });

  it("cuts to the given places, never rounding a holding up", () => {
    expect(formatAmountText("1.999999999", 2)).toBe("1.99");
  });

  it("never shows a holding too small for the row as zero", () => {
    expect(formatAmountText("0.000000001")).toBe("<0.00000001");
    expect(formatAmountText("0.4", 0)).toBe("<1");
  });

  it("keeps digits a float would lose", () => {
    expect(formatAmountText("900719925474099312.5")).toBe("900,719,925,474,099,312.5");
  });

  it("leaves anything that isn't a plain amount alone", () => {
    for (const text of ["Unavailable", "<0.01", "", "1e9"]) expect(formatAmountText(text)).toBe(text);
  });
});
