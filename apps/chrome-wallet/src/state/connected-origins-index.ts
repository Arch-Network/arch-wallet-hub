/**
 * Index of connected site origins that can be read while the wallet is
 * locked.
 *
 * `connectedSites` lives inside the encrypted keystore, so the service
 * worker can't tell whether a dapp is connected until the user unlocks.
 * Without that, a sign/send request from a connected site while locked
 * failed with "Site not connected" instead of opening the Approve window
 * (which shows Unlock first, then the request).
 *
 * This index lets the service worker make that one decision while
 * locked. It is a hint, never an authorization:
 *   - A site absent from the index is refused exactly as before.
 *   - A request let through by the index is re-checked against the
 *     decrypted `connectedSites` once the wallet is unlocked (the
 *     service worker on GET_PENDING_REQUEST, and the Approve page,
 *     which signs only with the origin's bound account).
 *
 * Privacy: origins are stored as salted SHA-256 digests, so the list of
 * connected sites isn't readable as plain text from
 * chrome.storage.local. A missing index (installs that haven't unlocked
 * since this shipped) reads as "unknown" and the caller refuses.
 */

export const CONNECTED_ORIGINS_INDEX_KEY = "arch_wallet_connected_origins_index";
const CONNECTED_ORIGINS_INDEX_LOCK = "arch_wallet_connected_origins_index";

interface IndexBlob {
  v: 1;
  salt: string;
  digests: string[];
}

function localArea(): chrome.storage.StorageArea | null {
  return (globalThis as any).chrome?.storage?.local ?? null;
}

function randomSalt(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function digestOrigin(salt: string, origin: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}\n${origin}`);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

function isIndexBlob(value: unknown): value is IndexBlob {
  const v = value as IndexBlob | null;
  return (
    !!v &&
    v.v === 1 &&
    typeof v.salt === "string" &&
    v.salt.length > 0 &&
    Array.isArray(v.digests) &&
    v.digests.every((d) => typeof d === "string")
  );
}

async function readIndex(): Promise<IndexBlob | null> {
  const area = localArea();
  if (!area) return null;
  try {
    const res = await area.get(CONNECTED_ORIGINS_INDEX_KEY);
    const blob = res?.[CONNECTED_ORIGINS_INDEX_KEY];
    return isIndexBlob(blob) ? blob : null;
  } catch {
    return null;
  }
}

let writes: Promise<unknown> = Promise.resolve();

/**
 * Coordinate index access across extension contexts (popup, side panel,
 * service worker). Each JS realm has its own `writes` chain, so without
 * a Web Lock an older realm finishing SHA-256 late could overwrite a
 * newer sync or resurrect an index that another realm just cleared.
 */
async function withCrossContextLock<T>(mode: "exclusive" | "shared", fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (typeof locks?.request !== "function") return fn();
  let entered = false;
  try {
    return await locks.request(CONNECTED_ORIGINS_INDEX_LOCK, { mode }, () => {
      entered = true;
      return fn();
    });
  } catch (err) {
    if (entered) throw err;
    return fn();
  }
}

/**
 * Replace the index with `origins`. Called after every keystore write
 * and on unlock, so it follows connect / disconnect from any page.
 * Best-effort: a failed write never fails the caller.
 */
export function syncConnectedOriginsIndex(origins: Iterable<string>): Promise<void> {
  const list = [...new Set(origins)];
  const run = writes.then(() =>
    withCrossContextLock("exclusive", async () => {
      const area = localArea();
      if (!area) return;
      const current = await readIndex();
      const salt = current?.salt ?? randomSalt();
      const digests = (await Promise.all(list.map((o) => digestOrigin(salt, o)))).sort();
      if (
        current &&
        current.digests.length === digests.length &&
        [...current.digests].sort().every((d, i) => d === digests[i])
      ) {
        return; // unchanged; skip the storage write
      }
      const blob: IndexBlob = { v: 1, salt, digests };
      await area.set({ [CONNECTED_ORIGINS_INDEX_KEY]: blob });
    }),
  );
  writes = run.catch(() => undefined);
  return run.catch(() => undefined);
}

export function clearConnectedOriginsIndex(): Promise<void> {
  const run = writes.then(() =>
    withCrossContextLock("exclusive", async () => {
      await localArea()?.remove(CONNECTED_ORIGINS_INDEX_KEY);
    }),
  );
  writes = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/**
 * Whether `origin` is in the index: true / false, or null when there is
 * no index to ask (treat as not connected).
 */
export async function isOriginInConnectedIndex(origin: string): Promise<boolean | null> {
  await writes;
  return withCrossContextLock("shared", async () => {
    const index = await readIndex();
    if (!index) return null;
    try {
      return index.digests.includes(await digestOrigin(index.salt, origin));
    } catch {
      return null;
    }
  });
}
