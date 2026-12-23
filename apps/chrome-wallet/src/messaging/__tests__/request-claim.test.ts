import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatWalletHubError } from "../../utils/sdk";
import { pendingRequestsStore } from "../pending-requests";
import { claimRequest, RequestClaimError, type ClaimMessage } from "../request-claim";
import { PENDING_REQUEST_TTL_MS } from "../request-timing";

/** What the service worker does with the two messages. */
const worker = async (message: ClaimMessage) =>
  message.type === "CLAIM_REQUEST"
    ? pendingRequestsStore.claim(message.requestId, message.claimId, message.submitting)
    : pendingRequestsStore.release(message.requestId, message.claimId);

/** Approve as the page does: claim, sign, check again, submit. */
async function approve(submit: () => void, sign: () => Promise<void> = async () => {}) {
  const claim = await claimRequest("r", worker);
  try {
    await pendingRequestsStore.authorize("r", claim.claimId, { refundable: false });
    await sign();
    await claim.beginSubmit();
    submit();
  } catch (err) {
    await claim.release();
    throw err;
  }
}

describe("claimRequest", () => {
  beforeEach(async () => {
    const data: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
          set: async (items: Record<string, unknown>) => void Object.assign(data, structuredClone(items)),
          remove: async (key: string) => void delete data[key],
        },
      },
    });
    await pendingRequestsStore.set({
      id: "r",
      type: "SEND_TRANSFER",
      origin: "https://dapp.example",
      createdAt: Date.now(),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("submits once when the same request is approved twice at once", async () => {
    const submit = vi.fn();
    const results = await Promise.allSettled([approve(submit), approve(submit), approve(submit)]);
    expect(submit).toHaveBeenCalledTimes(1);
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused).toHaveLength(2);
    expect(refused[0].reason).toBeInstanceOf(RequestClaimError);
    expect(refused[0].reason.message).toMatch(/already being processed/);
  });

  it("doesn't submit a request that expired at the signing prompt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const submit = vi.fn();
    const sign = async () => void vi.setSystemTime(Date.now() + PENDING_REQUEST_TTL_MS + 1);
    await expect(approve(submit, sign)).rejects.toThrow(/too old to approve/);
    expect(submit).not.toHaveBeenCalled();
  });

  it("doesn't submit a request that was answered at the signing prompt", async () => {
    const submit = vi.fn();
    const sign = async () => void (await pendingRequestsStore.take("r"));
    await expect(approve(submit, sign)).rejects.toThrow(/no longer available/);
    expect(submit).not.toHaveBeenCalled();
  });

  it("doesn't submit a request that never passed the spend caps", async () => {
    const claim = await claimRequest("r", worker);
    await expect(claim.beginSubmit()).rejects.toThrow(/hasn't passed the site's spend caps/);
  });

  it("can be approved again after signing fails", async () => {
    const submit = vi.fn();
    await expect(approve(submit, () => Promise.reject(new Error("cancelled")))).rejects.toThrow("cancelled");
    await approve(submit);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("is submitting from before the check until it is released", async () => {
    const claim = await claimRequest("r", worker);
    expect(claim.submitting).toBe(false);
    await pendingRequestsStore.authorize("r", claim.claimId, { refundable: false });
    const checked = claim.beginSubmit();
    expect(claim.submitting).toBe(true);
    await checked;
    expect((await pendingRequestsStore.get("r"))?.inFlight).toEqual({
      claimId: claim.claimId,
      submitting: true,
      authorized: true,
    });
    await claim.release();
    expect(claim.submitting).toBe(false);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("no receiver"))],
    ["throws", () => { throw new Error("Extension context invalidated."); }],
    ["answers nothing", async () => undefined],
  ])("treats a worker that %s as a refusal", async (_name, send) => {
    await expect(claimRequest("r", send)).rejects.toThrow(/Nothing was sent/);
  });

  it("gives up on a worker that never answers", async () => {
    vi.useFakeTimers();
    const refused = expect(claimRequest("r", () => new Promise(() => {}))).rejects.toThrow(/Nothing was sent/);
    await vi.advanceTimersByTimeAsync(40_000); // the claim, then its release
    await refused;
  });

  it("frees a claim whose answer got lost", async () => {
    await expect(
      claimRequest("r", async (message) => {
        await worker(message);
        throw new Error("the message port closed");
      }),
    ).rejects.toThrow(RequestClaimError);
    await expect(claimRequest("r", worker)).resolves.toBeTruthy();
  });

  it("its messages reach the user as written", async () => {
    await claimRequest("r", worker);
    const refused = await claimRequest("r", worker).catch((e) => e);
    expect(formatWalletHubError(refused)).toBe(refused.message);
    expect(refused.message).not.toContain("\u2014");
  });
});
