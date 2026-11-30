import { maskEmail } from "../db/recovery.js";

/**
 * Turnkey's gRPC code 3 is INVALID_ARGUMENT: the request body was rejected
 * (a missing attestation field, an unknown variant, a protobuf syntax error).
 * That is the caller's input. Other Turnkey failures stay server errors.
 */
export function isTurnkeyInvalidRequest(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === 3 || code === "3";
}

export type TurnkeySigninErrorCode =
  | "OTP_RATE_LIMITED"
  | "EMAIL_UNREACHABLE"
  | "INVALID_EMAIL";

export interface MappedTurnkeySigninError {
  statusCode: 400 | 422 | 429;
  code: TurnkeySigninErrorCode;
  message: string;
  retryAfterSeconds?: number;
}

const DEFAULT_OTP_RETRY_AFTER_SECONDS = 60;
const MAX_OTP_RETRY_AFTER_SECONDS = 3600;

const RATE_LIMIT_DETAIL_CODES = new Set([
  "MAX_OTP_INITIATED",
  "MAX_OTP_INITIATED_ERROR",
  "OTP_RATE_LIMITED",
  "RATE_LIMIT_EXCEEDED",
]);

const UNREACHABLE_DETAIL_CODES = new Set([
  "EMAIL_UNREACHABLE",
  "COULD_NOT_REACH_EMAIL",
  "EMAIL_DELIVERY_FAILED",
]);

const INVALID_EMAIL_DETAIL_CODES = new Set([
  "INVALID_EMAIL",
  "INVALID_EMAIL_MX_RECORD",
  "INVALID_EMAIL_TLD",
  "INVALID_EMAIL_ADDRESS",
]);

function normalizeToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

function parseRetryDelaySeconds(details: unknown[]): number | undefined {
  for (const detail of details) {
    if (!detail || typeof detail !== "object") continue;
    const rec = detail as Record<string, unknown>;
    const raw = rec.retryAfterSeconds ?? rec.retryAfter ?? rec.retryDelay;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return Math.min(MAX_OTP_RETRY_AFTER_SECONDS, Math.ceil(raw));
    }
    if (typeof raw === "string") {
      // Protobuf Duration JSON format is e.g. "60s" or "12.5s"
      const match = /^(\d+(?:\.\d+)?)s?$/i.exec(raw.trim());
      if (match) {
        const seconds = Number(match[1]);
        if (Number.isFinite(seconds) && seconds > 0) {
          return Math.min(MAX_OTP_RETRY_AFTER_SECONDS, Math.ceil(seconds));
        }
      }
    }
  }
  return undefined;
}

function mappedForCode(
  code: TurnkeySigninErrorCode,
  retryAfterSeconds?: number,
): MappedTurnkeySigninError {
  switch (code) {
    case "OTP_RATE_LIMITED":
      return {
        statusCode: 429,
        code: "OTP_RATE_LIMITED",
        message: "Too many verification codes requested. Please wait and try again.",
        retryAfterSeconds: retryAfterSeconds ?? DEFAULT_OTP_RETRY_AFTER_SECONDS,
      };
    case "EMAIL_UNREACHABLE":
      return {
        statusCode: 422,
        code: "EMAIL_UNREACHABLE",
        message: "We could not reach this email address. Check the address and try again.",
      };
    case "INVALID_EMAIL":
      return {
        statusCode: 400,
        code: "INVALID_EMAIL",
        message: "Please enter a valid email address.",
      };
  }
}

function matchMessageSubstring(text: string): TurnkeySigninErrorCode | null {
  const lower = text.toLowerCase();
  if (lower.includes("max number of otps have been initiated")) {
    return "OTP_RATE_LIMITED";
  }
  if (lower.includes("could not reach email")) {
    return "EMAIL_UNREACHABLE";
  }
  if (
    lower.includes("invalid email mx record") ||
    lower.includes("invalid email tld") ||
    lower.includes("invalid email address provided")
  ) {
    return "INVALID_EMAIL";
  }
  return null;
}

function matchStructuredDetails(details: unknown[]): TurnkeySigninErrorCode | null {
  for (const detail of details) {
    if (!detail || typeof detail !== "object") continue;
    const rec = detail as Record<string, unknown>;

    // 1. Structured error codes / reasons (Turnkey detail or google.rpc.ErrorInfo)
    for (const candidate of [rec.turnkeyCode, rec.errorCode, rec.reason, rec.code]) {
      const token = normalizeToken(candidate);
      if (!token) continue;
      if (RATE_LIMIT_DETAIL_CODES.has(token)) return "OTP_RATE_LIMITED";
      if (UNREACHABLE_DETAIL_CODES.has(token)) return "EMAIL_UNREACHABLE";
      if (INVALID_EMAIL_DETAIL_CODES.has(token)) return "INVALID_EMAIL";
    }

    // 2. google.rpc.BadRequest fieldViolations
    if (Array.isArray(rec.fieldViolations)) {
      for (const violation of rec.fieldViolations) {
        if (!violation || typeof violation !== "object") continue;
        const v = violation as Record<string, unknown>;
        if (typeof v.description === "string") {
          const hit = matchMessageSubstring(v.description);
          if (hit) return hit;
        }
      }
    }

    // 3. Structured detail message/description strings
    for (const candidate of [rec.message, rec.description, rec.error]) {
      if (typeof candidate === "string") {
        const hit = matchMessageSubstring(candidate);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/**
 * Map known Turnkey user-input / OTP-limit errors on `POST /v1/recovery/email/signin`
 * to 4xx responses. Any other Turnkey error returns `null` so it stays HTTP 500.
 *
 * Matches Turnkey's structured `details` first, falling back to message
 * substrings only when structured details don't identify the error.
 */
export function classifyTurnkeySigninError(err: unknown): MappedTurnkeySigninError | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as { code?: unknown; details?: unknown; message?: unknown };

  const details = Array.isArray(rec.details) ? rec.details : [];
  const retryAfterSeconds = details.length > 0 ? parseRetryDelaySeconds(details) : undefined;

  // Typed Turnkey SDK error code (e.g. TurnkeyErrorCodes.MAX_OTP_INITIATED_ERROR)
  const topToken = normalizeToken(rec.code);
  if (topToken && RATE_LIMIT_DETAIL_CODES.has(topToken)) {
    return mappedForCode("OTP_RATE_LIMITED", retryAfterSeconds);
  }

  // Only map Turnkey gRPC INVALID_ARGUMENT (code 3) user errors.
  // All other gRPC codes (13 INTERNAL, 14 UNAVAILABLE, etc.) stay 500.
  if (!isTurnkeyInvalidRequest(err)) return null;

  // 1. Prefer structured error details when present.
  if (details.length > 0) {
    const fromDetails = matchStructuredDetails(details);
    if (fromDetails) return mappedForCode(fromDetails, retryAfterSeconds);
  }

  // 2. Fall back to message substrings.
  if (typeof rec.message === "string" && rec.message) {
    const fromMessage = matchMessageSubstring(rec.message);
    if (fromMessage) return mappedForCode(fromMessage, retryAfterSeconds);
  }

  return null;
}

const EMAIL_IN_TEXT_RE = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+/g;

/**
 * Replace any email address appearing inside a Turnkey error message with its
 * masked form so warn logs never contain raw user email addresses.
 */
export function redactEmailsInText(text: string, knownEmail?: string): string {
  let out = text;
  if (knownEmail) {
    const trimmed = knownEmail.trim();
    if (trimmed) {
      const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped, "gi"), maskEmail(trimmed));
    }
  }
  return out.replace(EMAIL_IN_TEXT_RE, (match) => maskEmail(match));
}

/** Message text from a Turnkey (or any) error, with email addresses masked. */
export function turnkeyErrorText(err: unknown, knownEmail?: string): string {
  const raw =
    err && typeof err === "object" && "message" in err && (err as { message?: unknown }).message != null
      ? String((err as { message?: unknown }).message)
      : String(err ?? "");
  return redactEmailsInText(raw, knownEmail);
}

/**
 * Mask emails in an error's message and stack before it is logged or
 * rethrown. Fastify logs the thrown error, including the stack line that
 * repeats `message`, so redacting only the log field is not enough.
 * Call once: a masked address can still match the email regex at its tail.
 */
export function redactErrorForLog(err: unknown, knownEmail?: string): void {
  if (!err || typeof err !== "object") return;
  const rec = err as { message?: unknown; stack?: unknown };
  if (typeof rec.message === "string") {
    rec.message = redactEmailsInText(rec.message, knownEmail);
  }
  if (typeof rec.stack === "string") {
    rec.stack = redactEmailsInText(rec.stack, knownEmail);
  }
}
