import { PENDING_REQUEST_KEY_PREFIX } from "../../src/messaging/pending-requests";
import type { PendingRequest } from "../../src/messaging/types";
import type { StorageSeed } from "./seed";

// Synthetic dapp requests so the Approve page can be captured. The origin
// is a reserved example domain and nothing is ever signed or submitted.
export const APPROVE_ORIGIN = "https://dex.example.com";

export const APPROVE_CONNECTED_SITES = {
  [APPROVE_ORIGIN]: {
    origin: APPROVE_ORIGIN,
    connectedAt: 0,
    accountId: "fixture-native-email",
  },
};

export const APPROVE_BALANCE_LAMPORTS = 1_000_000_000;

export type ApproveFixtureId = "transfer" | "token" | "blind-sign";

const REQUESTS: Record<ApproveFixtureId, Pick<PendingRequest, "type" | "payload">> = {
  // More than APPROVE_BALANCE_LAMPORTS, so the danger notice renders.
  transfer: {
    type: "SEND_TRANSFER",
    payload: { to: "4Cbs147dJEke8u1QBPdCkgZLmsCnXZvPpzN2sAbQhBUo", lamports: "2500000000" },
  },
  // A mint the wallet doesn't know, so the "raw units" tag renders.
  token: {
    type: "SEND_TOKEN_TRANSFER",
    payload: {
      mint: "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR",
      to: "4Cbs147dJEke8u1QBPdCkgZLmsCnXZvPpzN2sAbQhBUo",
      amount: "1500000",
    },
  },
  "blind-sign": {
    type: "SIGN_ARCH_MESSAGE_HASH",
    payload: { messageHashHex: "5f".repeat(32) },
  },
};

export function approveRoute(id: ApproveFixtureId): string {
  return `/approve/${id}`;
}

/** `seed` plus the pending request, stamped now so it hasn't expired. */
export function withPendingRequest(seed: StorageSeed, id: ApproveFixtureId): StorageSeed {
  const request: PendingRequest = {
    id,
    origin: APPROVE_ORIGIN,
    createdAt: Date.now(),
    ...REQUESTS[id],
  };
  return {
    ...seed,
    session: { ...seed.session, [`${PENDING_REQUEST_KEY_PREFIX}${id}`]: request },
  };
}
