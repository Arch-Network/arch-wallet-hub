/**
 * Ending a Turnkey signing session without loading Turnkey.
 *
 * The wallet store locks and switches wallets from every context,
 * including the service worker, which never opens a session and must not
 * carry the Turnkey SDKs in its bundle. So this module has no
 * dependencies; `SessionManager` registers itself when a context loads it.
 */

/** Liveness pointer for the current session in `chrome.storage.session`. */
export const SHARED_SESSION_KEY = "arch-wallet:session-snapshot";

/**
 * `chrome.storage.session` shim. Returns `null` when the API isn't
 * available (e.g. vitest, plain browser tabs). Within the wallet
 * extension itself the API is always present.
 */
export function sessionStorage(): chrome.storage.StorageArea | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = typeof chrome !== "undefined" ? chrome : undefined;
  return c?.storage?.session ?? null;
}

export async function clearSharedSnapshot(): Promise<void> {
  const storage = sessionStorage();
  if (!storage) return;
  try {
    await storage.remove(SHARED_SESSION_KEY);
  } catch {
    // Best effort; a stale snapshot is refused on rehydration anyway.
  }
}

/**
 * Delete the IndexedDB session key pair without an `IndexedDbStamper`,
 * whose constructor throws when `window` is undefined (the service
 * worker). DB, store and key names are @turnkey/indexed-db-stamper 1.x's.
 */
function clearStamperKeyPair(idb: IDBFactory): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = idb.open("TurnkeyStamperDB", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("KeyStore");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("KeyStore", "readwrite");
      const store = tx.objectStore("KeyStore");
      store.delete("turnkeyKeyPair-pub");
      store.delete("turnkeyKeyPair-priv");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** Delete the on-disk session key, which popup, side panel and worker all share. */
export async function revokeStoredKeyPair(): Promise<void> {
  if (typeof globalThis.indexedDB === "undefined") return;
  try {
    await clearStamperKeyPair(globalThis.indexedDB);
  } catch {
    // Worst case the session simply ages out via its server-side
    // expirationSeconds; we don't want lock() to throw.
  }
}

let closeLiveSession: (() => Promise<void>) | null = null;

export function registerSessionCloser(close: () => Promise<void>): void {
  closeLiveSession = close;
}

/**
 * End the signing session, whichever context opened it. A context that
 * never loaded `SessionManager` holds no session in memory, so revoking
 * the stored one is all there is to do.
 */
export async function closeSigningSession(): Promise<void> {
  if (closeLiveSession) return closeLiveSession();
  await clearSharedSnapshot();
  await revokeStoredKeyPair();
}
