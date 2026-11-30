import { describe, expect, it } from "vitest";
import { validateSigninEmail } from "../emailValidation.js";

describe("validateSigninEmail", () => {
  it("accepts valid email addresses and trims outer whitespace", () => {
    expect(validateSigninEmail("alice@gmail.com")).toEqual({ ok: true, email: "alice@gmail.com" });
    expect(validateSigninEmail("  alice+wallet@sub.example.co.uk  ")).toEqual({
      ok: true,
      email: "alice+wallet@sub.example.co.uk",
    });
    expect(validateSigninEmail("user.name@domain.io")).toEqual({
      ok: true,
      email: "user.name@domain.io",
    });
  });

  it.each([
    "",
    "   ",
    "not-an-email",
    "@example.com",
    "alice@",
    "alice@localhost",
    "alice@b@example.com",
    "alice smith@example.com",
    ".alice@example.com",
    "alice.@example.com",
    "al..ice@example.com",
    "alice@.example.com",
    "alice@example.com.",
    "alice@ex..ample.com",
    "alice@-example.com",
    "alice@example-.com",
    "alice@example.c",
    "alice@example.123",
    `${"a".repeat(65)}@example.com`,
    `a@${"b".repeat(250)}.com`,
  ])("rejects syntactically invalid email %j", (bad) => {
    const res = validateSigninEmail(bad);
    expect(res).toMatchObject({ ok: false, code: "INVALID_EMAIL", reason: "syntax" });
  });

  it.each([".con", ".comm", ".xom", ".vom", ".comi"])(
    "rejects common typo TLD %s",
    (tld) => {
      const lower = validateSigninEmail(`alice@example${tld}`);
      expect(lower).toMatchObject({ ok: false, code: "INVALID_EMAIL", reason: "typo_tld" });

      const upper = validateSigninEmail(`alice@EXAMPLE${tld.toUpperCase()}`);
      expect(upper).toMatchObject({ ok: false, code: "INVALID_EMAIL", reason: "typo_tld" });
    },
  );

  it.each(["gmal.com", "gamil.com", "hmail.com"])(
    "rejects obvious Gmail domain typo %s with a 'Did you mean gmail.com?' hint",
    (domain) => {
      const res = validateSigninEmail(`alice@${domain}`);
      expect(res).toEqual({
        ok: false,
        code: "INVALID_EMAIL",
        reason: "typo_domain",
        message: "Invalid email domain. Did you mean gmail.com?",
        hint: "Did you mean gmail.com?",
      });
    },
  );

  it("matches Gmail domain typos case-insensitively and hints on gmail.<typo-tld>", () => {
    expect(validateSigninEmail("Alice@GMAL.COM")).toMatchObject({
      ok: false,
      code: "INVALID_EMAIL",
      hint: "Did you mean gmail.com?",
    });
    expect(validateSigninEmail("alice@gmail.con")).toMatchObject({
      ok: false,
      code: "INVALID_EMAIL",
      reason: "typo_tld",
      hint: "Did you mean gmail.com?",
    });
  });
});
