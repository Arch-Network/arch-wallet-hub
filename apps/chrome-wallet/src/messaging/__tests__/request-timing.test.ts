import { describe, expect, it } from "vitest";
import {
  APPROVAL_TIMEOUT_MS,
  PENDING_REQUEST_TTL_MS,
  SUBMIT_GRACE_MS,
  isPendingRequestOverdue,
  pageTimeoutMs,
} from "../request-timing";

/** How often the service worker looks for overdue requests. */
const SWEEP_MS = 60_000;

describe("request timing", () => {
  it("the page outlasts everything the wallet can still do with a request", () => {
    expect(APPROVAL_TIMEOUT_MS).toBeGreaterThan(PENDING_REQUEST_TTL_MS + SUBMIT_GRACE_MS + SWEEP_MS);
    for (const type of ["CONNECT", "SEND_TRANSFER", "SEND_TOKEN_TRANSFER", "SIGN_MESSAGE", "SIGN_ARCH_MESSAGE_HASH", "SIGN_PSBT"]) {
      expect(pageTimeoutMs(type)).toBe(APPROVAL_TIMEOUT_MS);
    }
  });

  it("requests nobody has to approve keep the short timeout", () => {
    for (const type of ["GET_ACCOUNT", "GET_BALANCE", "DISCONNECT"]) expect(pageTimeoutMs(type)).toBe(120_000);
  });

  it("only a request being submitted gets the grace period", () => {
    const createdAt = 1_000;
    const claimed = { createdAt, inFlight: { claimId: "c", submitting: false } };
    const submitting = { createdAt, inFlight: { claimId: "c", submitting: true } };
    const expired = createdAt + PENDING_REQUEST_TTL_MS + 1;
    expect(isPendingRequestOverdue({ createdAt }, expired - 1)).toBe(false);
    expect(isPendingRequestOverdue({ createdAt }, expired)).toBe(true);
    expect(isPendingRequestOverdue(claimed, expired)).toBe(true);
    expect(isPendingRequestOverdue(submitting, expired)).toBe(false);
    expect(isPendingRequestOverdue(submitting, expired + SUBMIT_GRACE_MS)).toBe(true);
  });
});
