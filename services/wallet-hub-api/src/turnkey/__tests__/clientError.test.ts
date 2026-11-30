import { describe, expect, it } from "vitest";
import {
  classifyTurnkeySigninError,
  isTurnkeyInvalidRequest,
  redactEmailsInText,
  redactErrorForLog,
  turnkeyErrorText,
} from "../clientError.js";

describe("isTurnkeyInvalidRequest", () => {
  it("matches Turnkey's invalid-request code", () => {
    expect(isTurnkeyInvalidRequest({ code: 3, message: "Turnkey error 3: invalid request" })).toBe(true);
    expect(isTurnkeyInvalidRequest({ code: "3" })).toBe(true);
  });

  it("leaves other Turnkey failures as server errors", () => {
    expect(isTurnkeyInvalidRequest({ code: 14, message: "unavailable" })).toBe(false);
    expect(isTurnkeyInvalidRequest(new Error("Turnkey error 3: invalid request"))).toBe(false);
    expect(isTurnkeyInvalidRequest(null)).toBe(false);
  });
});

describe("classifyTurnkeySigninError", () => {
  describe("structured details (preferred)", () => {
    it("maps structured OTP rate-limit detail to 429 OTP_RATE_LIMITED with Retry-After", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: opaque message",
        details: [
          { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "MAX_OTP_INITIATED" },
        ],
      });
      expect(mapped).toEqual({
        statusCode: 429,
        code: "OTP_RATE_LIMITED",
        message: "Too many verification codes requested. Please wait and try again.",
        retryAfterSeconds: 60,
      });
    });

    it("uses RetryInfo retryDelay from structured details when present", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: rate limited",
        details: [
          { turnkeyCode: "MAX_OTP_INITIATED_ERROR" },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "90s" },
        ],
      });
      expect(mapped).toMatchObject({
        statusCode: 429,
        code: "OTP_RATE_LIMITED",
        retryAfterSeconds: 90,
      });
    });

    it("maps top-level TurnkeyErrorCodes.MAX_OTP_INITIATED_ERROR to 429", () => {
      const mapped = classifyTurnkeySigninError({
        code: "MAX_OTP_INITIATED_ERROR",
        message: "too many",
      });
      expect(mapped).toMatchObject({
        statusCode: 429,
        code: "OTP_RATE_LIMITED",
        retryAfterSeconds: 60,
      });
    });

    it("maps structured EMAIL_UNREACHABLE detail to 422", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: opaque",
        details: [{ errorCode: "EMAIL_UNREACHABLE" }],
      });
      expect(mapped).toMatchObject({
        statusCode: 422,
        code: "EMAIL_UNREACHABLE",
      });
    });

    it("maps structured INVALID_EMAIL detail codes and BadRequest fieldViolations to 400", () => {
      expect(
        classifyTurnkeySigninError({
          code: 3,
          message: "Turnkey error 3: opaque",
          details: [{ reason: "INVALID_EMAIL_MX_RECORD" }],
        }),
      ).toMatchObject({ statusCode: 400, code: "INVALID_EMAIL" });

      expect(
        classifyTurnkeySigninError({
          code: 3,
          message: "Turnkey error 3: opaque",
          details: [{ reason: "INVALID_EMAIL_TLD" }],
        }),
      ).toMatchObject({ statusCode: 400, code: "INVALID_EMAIL" });

      expect(
        classifyTurnkeySigninError({
          code: 3,
          message: "Turnkey error 3: opaque",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.BadRequest",
              fieldViolations: [{ field: "contact", description: "invalid email address provided" }],
            },
          ],
        }),
      ).toMatchObject({ statusCode: 400, code: "INVALID_EMAIL" });
    });

    it("prefers structured details over conflicting message substrings", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: invalid email address provided",
        details: [{ reason: "EMAIL_UNREACHABLE" }],
      });
      expect(mapped).toMatchObject({
        statusCode: 422,
        code: "EMAIL_UNREACHABLE",
      });
    });
  });

  describe("message substring fallback", () => {
    it("maps max OTPs initiated message to 429 OTP_RATE_LIMITED with Retry-After", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: Max number of OTPs have been initiated please wait and try again",
        details: null,
      });
      expect(mapped).toMatchObject({
        statusCode: 429,
        code: "OTP_RATE_LIMITED",
        retryAfterSeconds: 60,
      });
    });

    it("maps could not reach email message to 422 EMAIL_UNREACHABLE", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: could not reach email",
        details: [],
      });
      expect(mapped).toMatchObject({
        statusCode: 422,
        code: "EMAIL_UNREACHABLE",
      });
    });

    it("maps invalid email MX record message to 400 INVALID_EMAIL", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: invalid email MX record for email alice@no-mx.invalid",
      });
      expect(mapped).toMatchObject({
        statusCode: 400,
        code: "INVALID_EMAIL",
      });
    });

    it("maps invalid email TLD message to 400 INVALID_EMAIL", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: invalid email TLD passed for email alice@example.con",
      });
      expect(mapped).toMatchObject({
        statusCode: 400,
        code: "INVALID_EMAIL",
      });
    });

    it("maps invalid email address provided message to 400 INVALID_EMAIL", () => {
      const mapped = classifyTurnkeySigninError({
        code: 3,
        message: "Turnkey error 3: invalid email address provided",
      });
      expect(mapped).toMatchObject({
        statusCode: 400,
        code: "INVALID_EMAIL",
      });
    });
  });

  describe("unmapped errors stay 500 (return null)", () => {
    it("leaves unrecognized code 3 errors as 500", () => {
      expect(
        classifyTurnkeySigninError({
          code: 3,
          message: "Turnkey error 3: invalid organization id",
        }),
      ).toBeNull();
    });

    it("leaves non-code-3 Turnkey errors as 500 even with email text", () => {
      expect(
        classifyTurnkeySigninError({
          code: 14,
          message: "Turnkey error 14: could not reach email service",
        }),
      ).toBeNull();
      expect(
        classifyTurnkeySigninError({
          code: 13,
          message: "Turnkey error 13: internal error",
        }),
      ).toBeNull();
    });

    it("leaves plain Error objects and non-objects as 500", () => {
      expect(
        classifyTurnkeySigninError(new Error("could not reach email")),
      ).toBeNull();
      expect(classifyTurnkeySigninError(null)).toBeNull();
      expect(classifyTurnkeySigninError("could not reach email")).toBeNull();
    });
  });
});

describe("redactEmailsInText", () => {
  it("masks email addresses embedded in Turnkey error messages", () => {
    const redacted = redactEmailsInText(
      "Turnkey error 3: invalid email MX record for email alice.smith@baddomain.xyz",
      "alice.smith@baddomain.xyz",
    );
    expect(redacted).not.toContain("alice.smith@baddomain.xyz");
    expect(redacted).toContain("a****h@baddomain.xyz");
  });

  it("masks email addresses even without a knownEmail argument", () => {
    const redacted = redactEmailsInText(
      "Turnkey error 3: invalid email TLD passed for email bob@example.con",
    );
    expect(redacted).not.toContain("bob@example.con");
    expect(redacted).toContain("b*b@example.con");
  });
});

describe("turnkeyErrorText / redactErrorForLog", () => {
  it("masks emails inside Max-OTP and unreachable-email messages, including the stack", () => {
    const email = "ada.wallet@example.com";
    const err = new Error(
      `Turnkey error 3: Max number of OTPs have been initiated for ${email}; could not reach email ${email}`,
    );
    const text = turnkeyErrorText(err, email);
    expect(text).not.toContain(email);
    expect(text).toContain("a****t@example.com");

    redactErrorForLog(err, email);
    expect(err.message).not.toContain(email);
    expect(err.stack).not.toContain(email);
  });
});
