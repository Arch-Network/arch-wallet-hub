import { describe, expect, it } from "vitest";
import {
  CONFIRM_CHANGE,
  CONFIRM_INTRO,
  CONFIRM_LATER,
  CONFIRM_TITLE,
  confirmCodeHint,
  confirmErrorMessage,
  isSixDigitCode,
} from "../confirm-copy";

describe("recovery email confirmation copy", () => {
  it("uses plain wording for the confirmation steps", () => {
    expect(CONFIRM_TITLE).toBe("Confirm your recovery email");
    expect(CONFIRM_INTRO).toContain("6-digit code");
    expect(CONFIRM_LATER).toBe("Confirm later");
    expect(CONFIRM_CHANGE).toBe("Use a different email");
    expect(confirmCodeHint("a***a@example.com")).toContain("a***a@example.com");
  });

  it("explains a wrong, expired, or limited code without extra detail", () => {
    expect(confirmErrorMessage(401, "fallback")).toMatch(/wrong or has expired/);
    expect(confirmErrorMessage(410, "fallback")).toMatch(/expired/);
    expect(confirmErrorMessage(429, "fallback")).toMatch(/Too many tries/);
    expect(confirmErrorMessage(500, "Could not confirm")).toBe("Could not confirm");
  });

  it("accepts only a 6-digit code", () => {
    expect(isSixDigitCode("123456")).toBe(true);
    expect(isSixDigitCode("12345")).toBe(false);
    expect(isSixDigitCode("12345a")).toBe(false);
  });
});
