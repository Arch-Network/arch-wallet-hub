/**
 * One writer at a time for the encrypted keystore, across every
 * extension context (popup, side panel, approve window, service worker).
 *
 * The keystore is a single blob, so every change is read, decrypt,
 * modify, encrypt, write. Two contexts doing that at once would each
 * write back what they read, and the later write would drop the earlier
 * change. Web Locks are shared by all contexts of the extension's origin
 * and are released by the browser when the holder goes away, so a closed
 * popup or a stopped service worker can't leave the keystore locked.
 *
 * Not re-entrant: `fn` must not call anything that takes this lock
 * again. Keep network calls and user prompts out of `fn`.
 */

export const KEYSTORE_LOCK_NAME = "arch_wallet_keystore";

let queue: Promise<unknown> = Promise.resolve();

/** Without Web Locks (unit tests), callers in this realm still take turns. */
function inRealmOrder<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

export async function withKeystoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (typeof locks?.request !== "function") return inRealmOrder(fn);
  // A refused request rejects, so the write fails instead of running unprotected.
  return locks.request(KEYSTORE_LOCK_NAME, { mode: "exclusive" }, fn);
}
