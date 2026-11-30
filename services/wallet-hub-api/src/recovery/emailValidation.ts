/**
 * Cheap server-side email validation run before calling Turnkey INIT_OTP_V3.
 *
 * Rejects malformed addresses, common TLD typos, and obvious Gmail domain
 * typos early with HTTP 400 (INVALID_EMAIL) so they never turn into Turnkey
 * MX/TLD errors or 5xx noise.
 */

const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
const MAX_DOMAIN_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

const LOCAL_PART_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/;
const TLD_RE = /^(?:[a-zA-Z]{2,}|xn--[a-zA-Z0-9-]{2,})$/;

const TYPO_TLDS = new Set(["con", "comm", "xom", "vom", "comi"]);

const GMAIL_TYPO_DOMAINS = new Set(["gmal.com", "gamil.com", "hmail.com"]);

export type EmailValidationResult =
  | { ok: true; email: string }
  | {
      ok: false;
      code: "INVALID_EMAIL";
      reason: "syntax" | "typo_tld" | "typo_domain";
      message: string;
      hint?: string;
    };

export function validateSigninEmail(rawEmail: string): EmailValidationResult {
  const email = rawEmail.trim();
  if (!email || email.length > MAX_EMAIL_LENGTH || /\s/.test(email)) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "syntax",
      message: "Please enter a valid email address.",
    };
  }

  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "syntax",
      message: "Please enter a valid email address.",
    };
  }

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (
    local.length > MAX_LOCAL_LENGTH ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !LOCAL_PART_RE.test(local)
  ) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "syntax",
      message: "Please enter a valid email address.",
    };
  }

  if (
    !domain ||
    domain.length > MAX_DOMAIN_LENGTH ||
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "syntax",
      message: "Please enter a valid email address.",
    };
  }

  const labels = domain.split(".");
  for (const label of labels) {
    if (!label || label.length > MAX_LABEL_LENGTH || !DOMAIN_LABEL_RE.test(label)) {
      return {
        ok: false,
        code: "INVALID_EMAIL",
        reason: "syntax",
        message: "Please enter a valid email address.",
      };
    }
  }

  const tld = labels[labels.length - 1]!.toLowerCase();
  if (!TLD_RE.test(tld)) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "syntax",
      message: "Please enter a valid email address.",
    };
  }

  const domainLower = domain.toLowerCase();

  if (TYPO_TLDS.has(tld)) {
    const isGmailTypo =
      labels.length === 2 &&
      (labels[0]!.toLowerCase() === "gmail" ||
        GMAIL_TYPO_DOMAINS.has(`${labels[0]!.toLowerCase()}.com`));
    const hint = isGmailTypo ? "Did you mean gmail.com?" : undefined;
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "typo_tld",
      message: hint
        ? `Invalid email domain. ${hint}`
        : "Invalid email domain. Please check for typos.",
      ...(hint ? { hint } : {}),
    };
  }

  if (GMAIL_TYPO_DOMAINS.has(domainLower)) {
    const hint = "Did you mean gmail.com?";
    return {
      ok: false,
      code: "INVALID_EMAIL",
      reason: "typo_domain",
      message: `Invalid email domain. ${hint}`,
      hint,
    };
  }

  return { ok: true, email };
}
