/**
 * Service-worker-safe pending request store.
 *
 * Pending requests must survive an MV3 service-worker restart, otherwise
 * the user will hit "Request not found" on the Approve popup whenever
 * the SW is idle-killed between the dapp's `connect()` call and the
 * user clicking Approve. We back the store with `chrome.storage.session`
 * which lives for the duration of the browser session and is never
 * persisted to disk.
 *
 * Each request lives under its own key, so two requests stored at the
 * same time can't overwrite each other's entry. Mutations also run one
 * at a time: `update` and `take` read and write in one step, and a
 * removed entry can't be written back by an `update` that read it
 * first.
 */

import { isPendingRequestExpired } from "./request-timing";
import type { PendingRequest } from "./types";

export { PENDING_REQUEST_TTL_MS } from "./request-timing";

export const PENDING_REQUEST_KEY_PREFIX = "arch_wallet_pending_request:";
/** Older builds kept every request in one map under this key. */
const LEGACY_MAP_KEY = "arch_wallet_pending_requests";

function keyFor(id: string): string {
  return `${PENDING_REQUEST_KEY_PREFIX}${id}`;
}

function sessionArea(): chrome.storage.StorageArea | null {
  return (globalThis as any).chrome?.storage?.session ?? null;
}

async function readOne(id: string): Promise<PendingRequest | null> {
  const area = sessionArea();
  if (!area || !id) return null;
  try {
    const res = await area.get(keyFor(id));
    const req = res?.[keyFor(id)];
    return req && typeof req === "object" ? (req as PendingRequest) : null;
  } catch {
    return null;
  }
}

async function readAll(): Promise<Record<string, PendingRequest>> {
  const area = sessionArea();
  if (!area) return {};
  try {
    const res = (await area.get(null)) ?? {};
    const out: Record<string, PendingRequest> = {};
    for (const [key, value] of Object.entries(res)) {
      if (key.startsWith(PENDING_REQUEST_KEY_PREFIX) && value && typeof value === "object") {
        out[key.slice(PENDING_REQUEST_KEY_PREFIX.length)] = value as PendingRequest;
      }
    }
    return out;
  } catch {
    return {};
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** Run `fn` after every mutation queued before it has finished. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export type ClaimResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "expired" | "in-flight" | "unauthorized" };

/** Change the claim `claimId` holds on a request. False when it no longer holds it, or the change can't be stored. */
function updateClaim(
  id: string,
  claimId: string,
  change: (inFlight: NonNullable<PendingRequest["inFlight"]>) => PendingRequest["inFlight"] | null,
): Promise<boolean> {
  return serialized(async () => {
    const current = await readOne(id);
    if (current?.inFlight?.claimId !== claimId) return false;
    const inFlight = change(current.inFlight);
    if (!inFlight) return false;
    try {
      await sessionArea()!.set({ [keyFor(id)]: { ...current, inFlight } });
    } catch {
      return false;
    }
    return true;
  });
}

export const pendingRequestsStore = {
  bindToolbar(id: string): Promise<boolean> {
    return serialized(async () => {
      const current = await readOne(id);
      if (current?.toolbarWindowId === undefined || current.toolbarBound) return false;
      await sessionArea()!.set({ [keyFor(id)]: { ...current, toolbarBound: true } });
      return true;
    });
  },

  reserveToolbar(id: string, toolbarWindowId: number): Promise<boolean> {
    return serialized(async () => {
      const area = sessionArea();
      const current = await readOne(id);
      if (!area || !current) return false;
      const entries = await area.get(null);
      if (Object.entries(entries).some(([key, req]) =>
        key.startsWith(PENDING_REQUEST_KEY_PREFIX) && req?.toolbarWindowId !== undefined)) return false;
      await area.set({ [keyFor(id)]: { ...current, toolbarWindowId } });
      return true;
    });
  },

  get(id: string): Promise<PendingRequest | null> {
    // Reads wait for queued writes so a caller never sees a request
    // it just removed, or misses one it just stored.
    return serialized(() => readOne(id));
  },

  /**
   * Persist a pending request. Returns false if storage is unavailable
   * or rejects the write (e.g., quota exceeded) so callers fail closed
   * instead of opening an approval window for an unstored request.
   */
  set(req: PendingRequest): Promise<boolean> {
    return serialized(async () => {
      const area = sessionArea();
      if (!area) return false;
      try {
        await area.set({ [keyFor(req.id)]: req });
        return true;
      } catch {
        return false;
      }
    });
  },

  /**
   * Merge `patch` into a stored request. Returns the updated request,
   * or null when it is no longer pending (nothing is written then).
   */
  update(id: string, patch: Partial<Omit<PendingRequest, "id">>): Promise<PendingRequest | null> {
    return serialized(async () => {
      const area = sessionArea();
      const current = await readOne(id);
      if (!area || !current) return null;
      const next = { ...current, ...patch, id };
      try {
        await area.set({ [keyFor(id)]: next });
      } catch {
        return null;
      }
      return next;
    });
  },

  /**
   * Mark a request as being handled by `claimId`. Only one of several
   * concurrent claims succeeds; its holder claims again with
   * `submitting` right before it submits, once the request is authorized.
   * An expired request is refused either way, and so is one whose mark
   * couldn't be stored.
   */
  claim(id: string, claimId: string, submitting: boolean, now = Date.now()): Promise<ClaimResult> {
    return serialized(async () => {
      const current = await readOne(id);
      if (!current) return { ok: false, reason: "unavailable" };
      if (current.inFlight && current.inFlight.claimId !== claimId) return { ok: false, reason: "in-flight" };
      if (isPendingRequestExpired(current, now)) return { ok: false, reason: "expired" };
      if (submitting && !current.inFlight?.authorized) return { ok: false, reason: "unauthorized" };
      const { refundable: _refundable, ...held } = current.inFlight ?? {};
      const next: PendingRequest = {
        ...current,
        inFlight: submitting ? { ...held, claimId, submitting } : { ...current.inFlight, claimId, submitting },
      };
      try {
        await sessionArea()!.set({ [keyFor(id)]: next });
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      return { ok: true };
    });
  },

  /** The claimed request fits its site's spend caps. False: treat it as refused. */
  authorize(id: string, claimId: string, opts: { refundable: boolean }): Promise<boolean> {
    return updateClaim(id, claimId, (inFlight) => ({
      ...inFlight,
      authorized: true,
      ...(opts.refundable && { refundable: true }),
    }));
  },

  /** Something was signed for the request. False: the signature must not be handed out. */
  markSigned(id: string, claimId: string): Promise<boolean> {
    return updateClaim(id, claimId, ({ refundable: _refundable, ...inFlight }) =>
      inFlight.authorized ? inFlight : null,
    );
  },

  /**
   * Undo `claim` after nothing was sent. Other holders' claims stay.
   * Resolves to the released claim.
   */
  release(id: string, claimId: string): Promise<PendingRequest["inFlight"]> {
    return serialized(async () => {
      const current = await readOne(id);
      if (current?.inFlight?.claimId !== claimId) return undefined;
      const { inFlight, ...next } = current;
      try {
        await sessionArea()?.set({ [keyFor(id)]: next });
      } catch {
        return undefined; // stays claimed until it expires
      }
      return inFlight;
    });
  },

  remove(id: string): Promise<void> {
    return serialized(async () => {
      try {
        await sessionArea()?.remove(keyFor(id));
      } catch {
        /* ignore */
      }
    });
  },

  /**
   * Remove a request and return it. Only one of several concurrent
   * callers gets the request back, so it is answered once. If `predicate`
   * returns false, the request is left untouched and null is returned.
   */
  take(key: string | { approvalTabId: number }, predicate?: (req: PendingRequest) => boolean): Promise<PendingRequest | null> {
    return serialized(async () => {
      // Resolve and remove a closed tab in the same operation. A signature
      // finishing after onRemoved must see that the request is gone.
      const current = typeof key === "string"
        ? await readOne(key)
        : Object.values(await readAll()).find((req) => req.approvalTabId === key.approvalTabId);
      if (!current) return null;
      if (predicate && !predicate(current)) return null;
      try {
        await sessionArea()?.remove(keyFor(current.id));
      } catch {
        /* ignore */
      }
      return current;
    });
  },

  list(): Promise<PendingRequest[]> {
    return serialized(async () => Object.values(await readAll()));
  },

  /** Drop the older builds' single-map entry, if any. */
  dropLegacyMap(): Promise<void> {
    return serialized(async () => {
      try {
        await sessionArea()?.remove(LEGACY_MAP_KEY);
      } catch {
        /* ignore */
      }
    });
  },

  clearAll(): Promise<void> {
    return serialized(async () => {
      const area = sessionArea();
      if (!area) return;
      try {
        const ids = Object.keys(await readAll());
        await area.remove([LEGACY_MAP_KEY, ...ids.map(keyFor)]);
      } catch {
        /* ignore */
      }
    });
  },
};
