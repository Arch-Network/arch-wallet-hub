/**
 * Refuses signatures for a dapp request that hasn't passed its site's
 * spend caps (`authorizeRequest` in `wallet-vault.ts`).
 *
 * The Approve window asks for signatures like any other wallet page. Which
 * request it is for comes from the browser context the worker bound to that
 * request, not from anything the page says.
 */
import type { BridgeRequest } from "../wallets/bridge/protocol";
import { pendingRequestsStore } from "./pending-requests";

const SIGNING_VAULT_METHODS: readonly unknown[] = ["signLocalArchPayload", "signLocalPsbt"];
const SIGNING_BRIDGE_METHODS: readonly unknown[] = [
  "signMessage",
  "signPsbt",
  "signBtcPsbt",
] satisfies BridgeRequest["method"][];

export const isSigningVaultMethod = (method: unknown): boolean => SIGNING_VAULT_METHODS.includes(method);
export const isSigningBridgeMethod = (method: unknown): boolean => SIGNING_BRIDGE_METHODS.includes(method);

/**
 * Run `sign` for a page in `contextId`. `isSigned` tells a result with a
 * signature from a failure; after a signature the request's spend can't be
 * refunded any more.
 */
export async function signFromContext<T>(
  contextId: number | "toolbar" | undefined,
  sign: () => Promise<T>,
  isSigned: (result: T) => boolean = () => true,
): Promise<T> {
  const request =
    contextId === undefined
      ? undefined
      : (await pendingRequestsStore.list()).find((r) =>
          r.type !== "CONNECT" &&
          (contextId === "toolbar" ? r.toolbarBound : r.approvalTabId === contextId),
        );
  if (!request) return sign();

  if (!request.inFlight?.authorized) {
    throw new Error("The wallet refused to sign: this request hasn't passed the site's spend caps.");
  }
  const result = await sign();
  if (isSigned(result) && !(await pendingRequestsStore.markSigned(request.id, request.inFlight.claimId))) {
    throw new Error("This request was closed before it was signed. Nothing was sent.");
  }
  return result;
}
