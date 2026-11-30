import type { PendingRequest } from "./types";

/**
 * - "connected": unlocked, and the origin is in `connectedSites`.
 * - "connected-locked": locked, and the origin is in the connected
 *   origins index. The request may open Approve (Unlock shows first),
 *   but must be re-checked after unlock: see `recheckDeferredSiteAccess`.
 * - "not-connected": refuse, or prompt to connect.
 */
export type SiteAccess = "connected" | "connected-locked" | "not-connected";

export interface SiteAccessDeps {
  isUnlocked(): Promise<boolean>;
  /** Authoritative check against the decrypted `connectedSites`. */
  isSiteConnected(origin: string): Promise<boolean>;
  /** Locked-readable hint: true / false, or null when there is no index. */
  isOriginInIndex(origin: string): Promise<boolean | null>;
}

export async function resolveSiteAccess(origin: string, deps: SiteAccessDeps): Promise<SiteAccess> {
  if (await deps.isUnlocked()) {
    return (await deps.isSiteConnected(origin)) ? "connected" : "not-connected";
  }
  // No index yet reads as not connected: the same answer as before
  // the index existed.
  return (await deps.isOriginInIndex(origin)) === true ? "connected-locked" : "not-connected";
}

/**
 * Re-check a request that was let through while locked, now that the
 * Approve page is asking for it. Returns false when the wallet is
 * unlocked and the origin turns out not to be connected; the caller
 * then refuses the request instead of showing it.
 */
export async function recheckDeferredSiteAccess(
  req: Pick<PendingRequest, "origin" | "type" | "siteCheckDeferred">,
  deps: Pick<SiteAccessDeps, "isUnlocked" | "isSiteConnected">,
): Promise<boolean> {
  if (!req.siteCheckDeferred || req.type === "CONNECT") return true;
  // Still locked: the page shows Unlock and asks again afterwards.
  if (!(await deps.isUnlocked())) return true;
  return deps.isSiteConnected(req.origin);
}
