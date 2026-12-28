import { PENDING_REQUEST_TTL_MS } from "./pending-requests";
import type { PendingRequest } from "./types";

export interface ConnectRequestDeps {
  store: {
    list(): Promise<PendingRequest[]>;
    update(id: string, patch: Partial<Omit<PendingRequest, "id">>): Promise<PendingRequest | null>;
  };
  /** Store the request and open its Approve surface. */
  openApproval(req: PendingRequest): Promise<void>;
  /** Bring a surface to the front; false when it no longer exists. */
  focusTab(tabId: number): Promise<boolean>;
}

/**
 * One Approve surface per origin for `connect()`. A call made while that
 * origin's surface is open joins its request instead of opening another,
 * and every joined caller gets the one answer.
 */
export function createConnectRequests(deps: ConnectRequestDeps) {
  const lastByOrigin = new Map<string, Promise<string>>();

  async function joinOpenRequest(req: PendingRequest): Promise<string | null> {
    const open = (await deps.store.list()).find(
      (r) =>
        r.type === "CONNECT" &&
        r.origin === req.origin &&
        (r.approvalTabId !== undefined || r.toolbarWindowId !== undefined) &&
        req.createdAt - r.createdAt <= PENDING_REQUEST_TTL_MS,
    );
    if (!open || (open.approvalTabId !== undefined && !await deps.focusTab(open.approvalTabId))) return null;

    const tabIds = new Set(open.joinedTabIds);
    if (typeof req.sourceTabId === "number" && req.sourceTabId !== open.sourceTabId) {
      tabIds.add(req.sourceTabId);
    }
    // Null once it has been answered: this caller then needs its own surface.
    const joined = await deps.store.update(open.id, { joinedTabIds: [...tabIds] });
    return joined ? open.id : null;
  }

  async function joinOrOpen(req: PendingRequest): Promise<string> {
    const joinedId = await joinOpenRequest(req);
    if (joinedId) return joinedId;
    await deps.openApproval(req);
    return req.id;
  }

  return {
    /** Resolves to the id of the request that will answer this call. */
    request(req: PendingRequest): Promise<string> {
      const { origin } = req;
      const run = () => joinOrOpen(req);
      // One at a time per origin, so a burst can't all miss the first surface.
      const next = (lastByOrigin.get(origin) ?? Promise.resolve()).then(run, run);
      lastByOrigin.set(origin, next);
      const forget = () => {
        if (lastByOrigin.get(origin) === next) lastByOrigin.delete(origin);
      };
      next.then(forget, forget);
      return next;
    },
  };
}
