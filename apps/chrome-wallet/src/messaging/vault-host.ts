/**
 * The service worker's side of `vault-rpc.ts`: answers wallet pages, tells
 * them when the wallet locks or unlocks, and keeps the worker, and with it
 * the key, alive while the wallet is unlocked.
 */
import { keystore } from "../crypto/keystore";
import { UNLOCKED_MARKER_KEY } from "../crypto/keystore-public";
import { provideVault } from "../state/vault-client";
import { walletVault } from "../state/wallet-vault";
import { isSigningVaultMethod, signFromWindow } from "./signing-gate";
import {
  type VaultResponse,
  decodeFromMessage,
  encodeForMessage,
  errorToMessage,
  isVaultMethod,
} from "./vault-rpc";

/** Where builds up to 0.10.3 kept the raw encryption key. */
const LEGACY_SESSION_KEY = "arch_wallet_session_key";

/** Chrome stops a worker after 30 seconds without an event or an extension API call. */
const KEEP_ALIVE_MS = 20_000;

let markerWrites: Promise<unknown> = Promise.resolve();

/** In order, so a quick lock after an unlock can't leave the marker set. */
function writeMarker(write: () => Promise<void>): void {
  markerWrites = markerWrites.then(write).catch(() => undefined);
}

let keepAliveTimer: ReturnType<typeof setInterval> | undefined;

/** Ends with the lock, and the auto-lock alarm makes sure there is one. */
function keepAliveWhileUnlocked(unlocked: boolean): void {
  clearInterval(keepAliveTimer);
  if (unlocked) keepAliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEP_ALIVE_MS);
}

/** Call once, first thing in the service worker. */
export function startVaultHost(opts: { onUnlock: () => void }): void {
  provideVault(walletVault);
  // A new worker has no key, whatever the last one left behind. Removing
  // the marker sends pages that were open across a restart to Unlock.
  writeMarker(() => chrome.storage.session.remove([LEGACY_SESSION_KEY, UNLOCKED_MARKER_KEY]));
  keystore.onLockChange((unlocked) => {
    keepAliveWhileUnlocked(unlocked);
    writeMarker(() =>
      unlocked
        ? chrome.storage.session.set({ [UNLOCKED_MARKER_KEY]: true })
        : chrome.storage.session.remove(UNLOCKED_MARKER_KEY),
    );
    if (unlocked) opts.onUnlock();
  });
}

/**
 * `fromWalletPage`: the sender is one of our own pages, not a content
 * script. `windowId`: the window that page is in, when it's in a tab.
 */
export async function answerVaultRequest(
  message: { method?: unknown; args?: unknown },
  fromWalletPage: boolean,
  windowId?: number,
): Promise<VaultResponse> {
  try {
    const { method, args } = message;
    if (!fromWalletPage || !isVaultMethod(method) || !Array.isArray(args)) throw new Error("Not authorized");
    const run = walletVault[method] as (...args: unknown[]) => Promise<unknown>;
    const call = () => run.apply(walletVault, args.map(decodeFromMessage));
    const value = await (isSigningVaultMethod(method) ? signFromWindow(windowId, call) : call());
    return { ok: true, value: encodeForMessage(value) };
  } catch (err) {
    return { ok: false, error: errorToMessage(err) };
  }
}
