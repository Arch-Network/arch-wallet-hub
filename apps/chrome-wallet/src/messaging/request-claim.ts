/**
 * The Approve page's hold on a request while it signs and submits it.
 *
 * The service worker grants a request to one claim at a time, so a second
 * click, or the same request open in another window, can't submit it again.
 * Claiming again right before the submit catches a request that expired or
 * was answered while the user was at the signing prompt.
 */

import { withTimeout } from "../utils/timeout";
import type { ClaimResult } from "./pending-requests";

const ANSWER_TIMEOUT_MS = 20_000;

const REFUSED: Record<Extract<ClaimResult, { ok: false }>["reason"], string> = {
  "in-flight": "This request is already being processed in another wallet window.",
  expired: "This request is too old to approve. Ask the site to send it again.",
  unavailable: "This request is no longer available. It may have been answered in another wallet window.",
  unauthorized: "This request hasn't passed the site's spend caps. Nothing was sent. Try again.",
};
const NO_ANSWER = "The wallet could not start this request. Nothing was sent. Try again.";

export class RequestClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestClaimError";
  }
}

export type ClaimMessage =
  | { type: "CLAIM_REQUEST"; requestId: string; claimId: string; submitting: boolean }
  | { type: "RELEASE_REQUEST"; requestId: string; claimId: string };

export interface RequestClaim {
  readonly claimId: string;
  /** True from just before the submission: it may be sent from then on. */
  readonly submitting: boolean;
  /** Call right before submitting. Throws RequestClaimError if it must not be sent. */
  beginSubmit(): Promise<void>;
  /** Nothing was sent: let the request be approved again. */
  release(): Promise<void>;
}

/** Throws RequestClaimError unless this caller now holds `requestId`. */
export async function claimRequest(
  requestId: string,
  send: (message: ClaimMessage) => Promise<unknown>,
): Promise<RequestClaim> {
  const claimId = crypto.randomUUID();
  let submitting = false;

  const ask = async (message: ClaimMessage): Promise<unknown> => {
    try {
      return await withTimeout(send(message), ANSWER_TIMEOUT_MS, "No answer from the service worker");
    } catch {
      return null; // no answer: treated as refused
    }
  };
  const claim = async () => {
    const result = (await ask({ type: "CLAIM_REQUEST", requestId, claimId, submitting })) as ClaimResult | null;
    if (result?.ok === true) return;
    throw new RequestClaimError((result && REFUSED[result.reason]) || NO_ANSWER);
  };
  const release = async () => {
    submitting = false;
    await ask({ type: "RELEASE_REQUEST", requestId, claimId });
  };

  try {
    await claim();
  } catch (err) {
    // The worker may have stored the claim and died before answering.
    await release();
    throw err;
  }
  return {
    claimId,
    get submitting() {
      return submitting;
    },
    async beginSubmit() {
      submitting = true;
      await claim();
    },
    release,
  };
}
