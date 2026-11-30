import { describe, it, expect } from "vitest";
import { hasInAppHistory } from "../back-navigation";

describe("hasInAppHistory", () => {
  it("is true after an in-wallet navigation", () => {
    expect(hasInAppHistory({ usr: null, key: "abc", idx: 2 })).toBe(true);
  });

  it("is false for the first entry or a page opened directly", () => {
    expect(hasInAppHistory({ usr: null, key: "default", idx: 0 })).toBe(false);
    expect(hasInAppHistory(null)).toBe(false);
    expect(hasInAppHistory(undefined)).toBe(false);
    expect(hasInAppHistory({ idx: "1" })).toBe(false);
  });
});
