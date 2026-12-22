/**
 * The service worker's end of the dapp events. Wallet UI pages write
 * state straight to storage, so changes are picked up there, not from
 * messages.
 */

import { keystore, SESSION_KEY_KEY } from "../crypto/keystore";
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
  // A password change stores the new blob before its key, and reads as
  // locked in between. The key's own change brings us back here.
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

/** Call synchronously at worker start, so a change can wake the worker. */
export function startProviderEvents(): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const stateWritten = area === "local" && "arch_wallet_keystore" in changes;
    const lockChanged = area === "session" && SESSION_KEY_KEY in changes;
    if (stateWritten || lockChanged) void syncProviderEvents();
  });
  void syncProviderEvents();
}
