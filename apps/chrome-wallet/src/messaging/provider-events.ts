/**
 * The service worker's end of the dapp events. It hears about changes where
 * they all pass: the keystore's writes, and its lock and unlock.
 */

import { keystore } from "../crypto/keystore";
import { walletStore } from "../state/wallet-store";
import { diffProviderViews, providerView, type ProviderEvent, type ProviderView } from "./provider-view";

/** Session storage: survives worker restarts, and content scripts can't read it. */
const VIEW_KEY = "arch_wallet_provider_view";

async function deliver(events: ProviderEvent[]): Promise<void> {
  if (events.length === 0) return;
  for (const tab of await chrome.tabs.query({ discarded: false })) {
    if (typeof tab.id !== "number" || !tab.url) continue;
    const origin = new URL(tab.url).origin;
    // "null" is shared by every file: and data: page, so it names nobody.
    if (origin === "null") continue;
    for (const event of events) {
      if (event.origin !== origin) continue;
      chrome.tabs
        .sendMessage(
          tab.id,
          { channel: "arch-wallet-provider", direction: "to-page", ...event },
          { frameId: 0 },
        )
        .catch(() => {});
    }
  }
}

async function publish(): Promise<void> {
  const state = await walletStore.getState();
  // A password change stores the new blob before it swaps the key, so a
  // read in between comes back locked. Nothing a site can see has changed.
  if (state.locked && state.initialized && (await keystore.isUnlocked())) return;

  const stored = await chrome.storage.session.get(VIEW_KEY);
  const prev = (stored[VIEW_KEY] as ProviderView | undefined) ?? null;
  const next = providerView(state, prev);
  await chrome.storage.session.set({ [VIEW_KEY]: next });
  await deliver(diffProviderViews(prev, next));
}

let queue: Promise<void> = Promise.resolve();

/** Tell connected sites what has changed. One run at a time, in order. */
export function syncProviderEvents(): Promise<void> {
  queue = queue.then(publish).catch((err) => {
    console.warn("[arch-wallet] could not send provider events", err);
  });
  return queue;
}

/**
 * Call synchronously at worker start, so a change can wake the worker.
 *
 * A stopped worker takes the key with it and nothing runs to say so. The
 * sync made here on the next start is what reports that lock.
 */
export function startProviderEvents(): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && "arch_wallet_keystore" in changes) void syncProviderEvents();
  });
  keystore.onLockChange(() => void syncProviderEvents());
  void syncProviderEvents();
}
