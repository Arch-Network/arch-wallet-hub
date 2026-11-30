import { describe, expect, it, vi } from "vitest";
import {
  isPendingRequestExpired,
  lookupPendingRequest,
  msUntilPendingRequestExpires,
} from "../pending-request-lookup";
import { PENDING_REQUEST_TTL_MS } from "../pending-requests";
import type { PendingRequest } from "../types";

const NOW = 1_700_000_000_000;
const sleep = vi.fn(async () => undefined);

function req(extra: Partial<PendingRequest> = {}): PendingRequest {
  return { id: "r1", type: "SIGN_MESSAGE", origin: "https://dapp.example", createdAt: NOW - 1000, ...extra };
}

describe("lookupPendingRequest", () => {
  it("returns the request", async () => {
    const send = vi.fn(async () => req());
    const res = await lookupPendingRequest("r1", { send, now: () => NOW, sleep });
    expect(res).toEqual({ state: "found", request: req() });
    expect(send).toHaveBeenCalledWith({ type: "GET_PENDING_REQUEST", requestId: "r1" });
  });

  it("asks again while the service worker hasn't got it yet", async () => {
    const send = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("worker restarting")).mockResolvedValue(req());
    const res = await lookupPendingRequest("r1", { send, now: () => NOW, sleep });
    expect(res.state).toBe("found");
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("reports unavailable instead of waiting forever", async () => {
    const send = vi.fn(async () => null);
    const res = await lookupPendingRequest("r1", { send, now: () => NOW, sleep, attempts: 3 });
    expect(res).toEqual({ state: "unavailable" });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("reports an expired request as unavailable", async () => {
    const send = vi.fn(async () => req({ createdAt: NOW - PENDING_REQUEST_TTL_MS - 1 }));
    expect(await lookupPendingRequest("r1", { send, now: () => NOW, sleep })).toEqual({ state: "unavailable" });
  });

  it("ignores a response for a different request", async () => {
    const send = vi.fn(async () => req({ id: "other" }));
    expect(await lookupPendingRequest("r1", { send, now: () => NOW, sleep, attempts: 2 })).toEqual({
      state: "unavailable",
    });
  });

  it("reports unavailable without a request id", async () => {
    const send = vi.fn();
    expect(await lookupPendingRequest(undefined, { send, sleep })).toEqual({ state: "unavailable" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("expiry helpers", () => {
  it("counts down to the TTL", () => {
    const r = { createdAt: NOW };
    expect(isPendingRequestExpired(r, NOW + PENDING_REQUEST_TTL_MS)).toBe(false);
    expect(isPendingRequestExpired(r, NOW + PENDING_REQUEST_TTL_MS + 1)).toBe(true);
    expect(msUntilPendingRequestExpires(r, NOW + 1000)).toBe(PENDING_REQUEST_TTL_MS - 1000);
    expect(msUntilPendingRequestExpires(r, NOW + PENDING_REQUEST_TTL_MS + 5)).toBe(0);
  });
});
