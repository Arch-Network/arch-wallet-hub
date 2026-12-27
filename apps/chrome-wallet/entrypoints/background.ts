// Buffer shim MUST be first -- some signing utilities (BIP-322 / PSBT)
// pulled in via the wallet store transitively reference `Buffer` at
// module init when used from the service worker context.
import "../src/utils/buffer-polyfill";
import { walletStore } from "../src/state/wallet-store";
import { onWalletSelectionSaved, refundRequestSpend } from "../src/state/wallet-vault";
import { staysUnlockedWhenScreenLocks } from "../src/state/auto-lock";
import { OPEN_AS_KEY, readOpenAsPreference } from "../src/state/open-as-preference";
import { pendingRequestsStore } from "../src/messaging/pending-requests";
import { isPendingRequestOverdue } from "../src/messaging/request-timing";
import { keystore } from "../src/crypto/keystore";
import { answerVaultRequest, startVaultHost } from "../src/messaging/vault-host";
import { errorToMessage, VAULT_MESSAGE } from "../src/messaging/vault-rpc";
import { isSigningBridgeMethod, signFromWindow } from "../src/messaging/signing-gate";
import { createConnectRequests } from "../src/messaging/connect-requests";
import { startProviderEvents } from "../src/messaging/provider-events";
import { toProviderAccount } from "../src/messaging/provider-view";
import { readProviderBalance } from "../src/messaging/get-balance";
import { isOriginInConnectedIndex } from "../src/state/connected-origins-index";
import {
  recheckDeferredSiteAccess,
  resolveSiteAccess,
  type SiteAccessDeps,
} from "../src/messaging/site-access";
import type { PendingRequest } from "../src/messaging/types";
import type { OpenAsMode } from "../src/state/types";
import type { BridgeConnectResult, BridgeResponse } from "../src/wallets/bridge/protocol";
import { BridgeError } from "../src/wallets/bridge/errors";
import { isTimeoutError, TIMEOUT_ERROR_CODE, TimeoutError } from "../src/utils/timeout";
import { relinkedAddresses } from "../src/wallets/relink";
import { isInternalUiSenderFor } from "../src/utils/internal-sender";
import { DEFAULT_HUB_BASE_URL } from "../src/state/types";
import { getIndexer } from "../src/utils/indexer";
import { parseU64DecimalString } from "../src/utils/u64-amount";
import {
  applyDiagnosticsRuntime,
  GET_RECENT_LOGS_MESSAGE,
  getRecentLogs,
  installGlobalErrorHandlers,
} from "../src/utils/log";
import { installNotificationClickHandler } from "../src/utils/notifications";
import { readPopupBounds } from "../src/utils/popup-bounds";
import {
  forgetWalletWindowId,
  openOrFocusWalletWindow,
} from "../src/utils/wallet-window";
import {
  CLOSE_THIS_WINDOW_MESSAGE,
  SHOULD_CLOSE_WALLET_WINDOW_MESSAGE,
  suppressWalletAutoClose,
  walletDismissAllowed,
} from "../src/utils/wallet-autoclose";
import { ArchPrimeClient } from "../src/prime/client";
import {
  capturePrimeBadgeEpoch,
  clearPrimeBadge,
  commitPrimeBadge,
  invalidatePrimeBadge,
  refreshPrimeBadge,
} from "../src/prime/badge";
import { readPrimeBadgeAlertsEnabled } from "../src/prime/alerts-preference";
import { createFunding } from "../src/prime/funding-service";
import { PRIME_FUND_MESSAGE } from "../src/prime/funding-types";
import { evaluatePrimeHealth } from "../src/prime/health";
import {
  PRIME_BADGE_ALARM,
  PRIME_BADGE_ALERTS_KEY,
  PRIME_GET_PORTFOLIO_MESSAGE,
  PRIME_REFRESH_BADGE_MESSAGE,
} from "../src/prime/types";

const AUTO_LOCK_ALARM = "arch-wallet-auto-lock";
const PENDING_GC_ALARM = "arch-wallet-pending-gc";
const primeClient = new ArchPrimeClient();
const primeFunding = createFunding({
  isUnlocked: () => keystore.isUnlocked(),
  getState: () => walletStore.getState(),
  getIndexer,
  requestExternal: (message) => requestExternalWalletViaConnector(message),
  onSent: () => primeClient.clearCache(),
});

const primeBadgeDeps = {
  isUnlocked: () => keystore.isUnlocked(),
  isAlertsEnabled: readPrimeBadgeAlertsEnabled,
  getState: () => walletStore.getState(),
};

function refreshPrimeBadgeNow(force = false) {
  return refreshPrimeBadge({ ...primeBadgeDeps, client: primeClient, force });
}

/** Lock or unlock: Prime reads already under way must not be badged or cached. */
function invalidatePrimeReads(): void {
  invalidatePrimeBadge();
  primeClient.clearCache();
}

/**
 * Cryptographically random request id (122 bits of entropy).
 * Previous implementation combined `Date.now()` + 31 bits of
 * `Math.random()`, which was guessable from a co-resident dapp tab
 * and let an attacker forge APPROVE_/REJECT_REQUEST messages.
 */
function genId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * SECURITY: every chrome.runtime.onMessage handler must verify the
 * sender, otherwise:
 *   - A co-installed malicious extension can call
 *     `chrome.runtime.sendMessage(OUR_EXTENSION_ID, ...)` and drive
 *     our provider APIs (CONNECT/SIGN_MESSAGE/SIGN_PSBT/SEND_TRANSFER)
 *     while spoofing `sender.tab.url` to make us record a wrong origin.
 *   - The same extension can call APPROVE_REQUEST/REJECT_REQUEST to
 *     consent on the user's behalf without a popup ever opening.
 *
 * We only ever accept messages from our own extension. Anything else
 * is rejected and audited.
 */
function isOwnSender(sender: chrome.runtime.MessageSender): boolean {
  // sender.id is set for both content-script and extension-page
  // senders. Cross-extension messages also carry sender.id but it'll
  // be the *other* extension's id.
  return sender?.id === chrome.runtime.id;
}

/**
 * Approve-popup messages additionally must come from an extension
 * page (popup.html / sidepanel.html), not a content script. Content
 * scripts have `sender.tab` populated; extension pages don't (unless
 * the page is loaded inside a tab, which we treat the same way as a
 * popup since it's still our extension origin).
 */
function isInternalUiSender(sender: chrome.runtime.MessageSender): boolean {
  // Fails closed on a missing sender.url (see internal-sender.ts).
  return isInternalUiSenderFor(sender, {
    id: chrome.runtime.id,
    baseUrl: chrome.runtime.getURL("/"),
  });
}

/**
 * Configure the toolbar action so clicking the icon opens either a
 * resizable window or the Chrome side panel, per the user's preference.
 *
 * The anchored toolbar bubble cannot be resized — Chrome sizes it to the
 * page and ignores dragging. Popup mode therefore leaves the action
 * without a popup so `action.onClicked` can open a real window.
 */
async function applyOpenAsPreference(mode: OpenAsMode): Promise<void> {
  try {
    await chrome.action.setPopup({ popup: "" });
    if (mode === "sidepanel" && chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } else if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    }
  } catch (err) {
    console.warn("[arch-wallet] applyOpenAsPreference failed", err);
  }
}

let openAsSync = Promise.resolve();
function syncOpenAsFromStorage(): Promise<void> {
  // Serialize Chrome's two action-setting calls so rapid toggles cannot
  // leave a popup configured alongside side-panel click behavior.
  openAsSync = openAsSync.then(async () => {
    const saved = await readOpenAsPreference();
    const mode = saved ?? (await walletStore.getState()).openAs;
    await applyOpenAsPreference(mode);
  }).catch((err) => {
    // A transient read failure should not reset the user's toolbar mode.
    console.warn("[arch-wallet] Could not restore open mode", err);
  });
  return openAsSync;
}

/**
 * Mirror the persisted Diagnostics toggles (debug mode, Sentry
 * opt-in) into the SW realm's `log` module. Swallows errors so a
 * malformed state blob can't take the SW down at boot.
 */
async function syncDiagnosticsFromStorage(): Promise<void> {
  try {
    const state = await walletStore.getState();
    applyDiagnosticsRuntime({
      debugMode: !!state.debugMode,
      sentryOptIn: !!state.sentryOptIn,
    });
  } catch {
    /* boot-time read failure shouldn't block SW startup */
  }
}

/** Restart the auto-lock countdown. Called on unlock and on user activity. */
async function rescheduleAutoLock(): Promise<void> {
  try {
    const state = await walletStore.getState();
    const minutes = state.autoLockMinutes ?? 60;
    chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: minutes });
    if (chrome.idle?.setDetectionInterval) {
      // Convert minutes -> seconds, clamp to chrome's 15s..240min window.
      const sec = Math.max(15, Math.min(minutes * 60, 4 * 60 * 60));
      chrome.idle.setDetectionInterval(sec);
    }
  } catch {
    /* ignore */
  }
}

/**
 * The user is back. An alarm that came due while the computer slept may not
 * have fired yet, and restarting it would keep the wallet open past its time.
 */
async function onUserActive(): Promise<void> {
  const alarm = await chrome.alarms.get(AUTO_LOCK_ALARM);
  if (alarm && alarm.scheduledTime <= Date.now()) await lockNow();
  else await rescheduleAutoLock();
}

/** Locks when the setting can't be read. */
async function onScreenLocked(): Promise<void> {
  const minutes = await walletStore.getState().then((state) => state.autoLockMinutes, () => 0);
  if (!staysUnlockedWhenScreenLocks(minutes)) await lockNow();
}

const siteAccessDeps: SiteAccessDeps = {
  isUnlocked: () => keystore.isUnlocked(),
  isSiteConnected: (origin) => walletStore.isSiteConnected(origin),
  isOriginInIndex: isOriginInConnectedIndex,
};

async function lockNow(): Promise<void> {
  primeFunding.wipe();
  invalidatePrimeReads();
  const wasUnlocked = await keystore.isUnlocked();
  await clearPrimeBadge();
  await walletStore.lock();
  // Requests the user was looking at when the wallet locked are
  // answered and their windows closed, rather than dropped (which left
  // the dapp waiting forever). Requests that arrived while already
  // locked are waiting on Unlock and stay. So does one being submitted:
  // it may have been sent, and its page answers with the outcome.
  if (!wasUnlocked) return;
  for (const req of await pendingRequestsStore.list()) {
    await rejectAndCleanup(req.id, "Wallet locked", { onlyIf: (r) => !r.inFlight?.submitting });
  }
}

type ProviderResponse = { success: boolean; data?: unknown; error?: string; code?: string };

/**
 * Deliver an RPC response back to the originating dapp tab only. We
 * used to broadcast to every tab via `chrome.tabs.query({})` which
 * widened leakage of signatures / PSBT bytes: any page with the
 * content script injected could observe other dapps' responses if it
 * could correlate request ids. Per-tab routing closes that hole.
 */
function deliverResponseToTab(
  sourceTabId: number | undefined,
  requestId: string,
  response: ProviderResponse,
): void {
  if (typeof sourceTabId !== "number") return;
  chrome.tabs
    .sendMessage(sourceTabId, {
      channel: "arch-wallet-provider",
      direction: "to-page",
      requestId,
      response,
    })
    .catch(() => {});
}

/** Answer the tab that made a request, and any tab that joined it. */
function answerRequest(
  pending: PendingRequest,
  response: ProviderResponse,
): void {
  for (const tabId of [pending.sourceTabId, ...(pending.joinedTabIds ?? [])]) {
    deliverResponseToTab(tabId, pending.id, response);
  }
}

// ── External-wallet connector window ─────────────────────────────────
//
// Rather than depending on whatever tab the user happens to have
// active, we open a small popup window on a URL we control
// (/v1/extension/connect on the configured Hub). External wallets
// (Xverse / UniSat) inject their providers into that page
// because it's a normal http(s) origin, our content script attaches
// automatically (host_permissions: <all_urls>), and we get a stable,
// scriptable target for every bridge call until the flow completes.
//
// Lifecycle:
//   - opened lazily on first bridge call
//   - reused across subsequent calls in the same flow
//   - closed when the popup signals CLOSE_EXTERNAL_CONNECTOR
//   - closed on idle (no bridge call for CONNECTOR_IDLE_MS after the last one settles)
//   - cleared if the user closes the window manually, failing any
//     request still waiting on it

type ConnectorTab = { windowId: number; tabId: number };
let connectorTab: ConnectorTab | null = null;
let connectorIdleAlarmName = "arch-wallet-external-connector-idle";
const CONNECTOR_IDLE_MS = 90_000;
/** Bridge calls awaiting the connector page, keyed by request id. */
const connectorInFlight = new Map<string, (response: BridgeResponse) => void>();
const CONNECTOR_CLOSED: BridgeResponse = {
  success: false,
  code: "WINDOW_CLOSED",
  error: "The wallet connection window was closed before the request finished.",
};

async function getConnectorUrl(): Promise<string> {
  let base = DEFAULT_HUB_BASE_URL;
  try {
    const state = await walletStore.getState();
    if (state?.hubBaseUrl) base = state.hubBaseUrl;
  } catch {
    /* keystore may be locked or uninitialized; default is fine */
  }
  return `${base.replace(/\/+$/, "")}/v1/extension/connect`;
}

function waitForTabComplete(tabId: number, timeoutMs = 15_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
    };
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      err ? reject(err) : resolve();
    };
    const listener = (changedId: number, info: chrome.tabs.TabChangeInfo) => {
      if (changedId === tabId && info.status === "complete") finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(
      () => finish(new TimeoutError("Connector window did not finish loading in time")),
      timeoutMs,
    );
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab?.status === "complete") finish();
      },
      () => finish(new Error("Connector tab disappeared")),
    );
  });
}

async function ensureConnectorTab(): Promise<ConnectorTab> {
  if (connectorTab) {
    try {
      const tab = await chrome.tabs.get(connectorTab.tabId);
      if (tab?.id) return connectorTab;
    } catch {
      /* tab gone, fall through */
    }
    connectorTab = null;
  }
  const url = await getConnectorUrl();
  const win = await chrome.windows.create({
    url,
    type: "popup",
    width: 360,
    height: 440,
    focused: true,
  });
  const tab = win?.tabs?.[0];
  if (!win?.id || !tab?.id) {
    throw new Error("Failed to open Arch Wallet connector window");
  }
  await waitForTabComplete(tab.id);
  connectorTab = { windowId: win.id, tabId: tab.id };
  return connectorTab;
}

async function closeConnectorTab(): Promise<void> {
  const tab = connectorTab;
  connectorTab = null;
  failConnectorInFlight(CONNECTOR_CLOSED);
  if (!tab) return;
  try {
    await chrome.windows.remove(tab.windowId);
  } catch {
    /* already closed */
  }
}

function scheduleConnectorIdleClose(): void {
  // Single rolling alarm, armed when the last in-flight bridge call
  // settles. Guards against the popup crashing / being dismissed
  // without the explicit close signal.
  chrome.alarms.create(connectorIdleAlarmName, {
    delayInMinutes: CONNECTOR_IDLE_MS / 60_000,
  });
}

function failConnectorInFlight(response: BridgeResponse): void {
  for (const settle of connectorInFlight.values()) settle(response);
  connectorInFlight.clear();
}

const CONTENT_SCRIPT_FILE = "content-scripts/content.js";
const CONNECTOR_SCRIPT_FILE = "connector.js";

/**
 * Chrome injects a manifest content script at navigation only, so a tab
 * open before an install has no bridge, and one open across an update
 * keeps a bridge whose extension context is gone. Both get one here.
 */
async function injectBridgeIntoOpenTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({ discarded: false });
  await Promise.allSettled(
    tabs.map((tab) =>
      tab.id === undefined
        ? undefined
        : // Rejects for pages no extension may script (chrome://, the Web Store).
          chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [CONTENT_SCRIPT_FILE] }),
    ),
  );
}

async function sendToConnector(target: ConnectorTab, payload: unknown): Promise<BridgeResponse> {
  // Every time, not once per window: a reload of the page drops the bridge.
  await chrome.scripting.executeScript({
    target: { tabId: target.tabId },
    files: [CONNECTOR_SCRIPT_FILE],
    world: "MAIN",
  });
  try {
    return await chrome.tabs.sendMessage(target.tabId, payload);
  } catch (err: any) {
    if (!String(err?.message ?? "").includes("Receiving end does not exist")) {
      throw err;
    }
    // Content script not attached yet (rare: the page loaded before
    // chrome.scripting bound our matches). Force-inject and retry.
    await chrome.scripting.executeScript({
      target: { tabId: target.tabId },
      files: [CONTENT_SCRIPT_FILE],
    });
    return await chrome.tabs.sendMessage(target.tabId, payload);
  }
}

async function requestExternalWalletViaConnector(message: any): Promise<BridgeResponse> {
  const target = await ensureConnectorTab();
  const requestId =
    globalThis.crypto?.randomUUID?.() ??
    `external-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const payload = { type: "EXTERNAL_WALLET_PAGE_REQUEST", requestId, request: message.request };
  await chrome.alarms.clear(connectorIdleAlarmName);
  // Refocus the connector window before each bridge call. The
  // external wallet's confirmation UI (Xverse / UniSat)
  // mounts inside the connector page; if the window is in the
  // background the prompt is invisible to the user, which presents
  // as a silent hang while we wait for a response.
  try {
    await chrome.windows.update(target.windowId, { focused: true, drawAttention: true });
  } catch {
    /* window may have been closed between ensureConnectorTab and now */
  }
  const closed = new Promise<BridgeResponse>((resolve) => connectorInFlight.set(requestId, resolve));
  try {
    return await Promise.race([
      sendToConnector(target, payload).catch((err): BridgeResponse => {
        // Closing the window tears down the message port; report that, not the port error.
        // Chrome often rejects `tabs.sendMessage` with a closed-channel error before
        // `windows.onRemoved` fires and clears `connectorTab`.
        const msg = String(err?.message ?? "");
        if (
          connectorTab?.windowId !== target.windowId ||
          msg.includes("No tab with id") ||
          msg.includes("message channel closed") ||
          msg.includes("message port closed")
        ) {
          if (connectorTab?.windowId === target.windowId) connectorTab = null;
          return CONNECTOR_CLOSED;
        }
        throw err;
      }),
      closed,
    ]);
  } finally {
    connectorInFlight.delete(requestId);
    if (connectorInFlight.size === 0) scheduleConnectorIdleClose();
  }
}

/** Re-run connect for a linked account and store the addresses its wallet reports on the current network. */
async function relinkExternalAddresses(accountId: string): Promise<BridgeResponse<null>> {
  const state = await walletStore.getState();
  const account = state.accounts.find((a) => a.id === accountId);
  if (!account || account.kind !== "external" || !account.externalProvider) {
    return { success: false, code: "UNSUPPORTED", error: "Only linked Xverse or UniSat accounts can be reconnected." };
  }
  const response = await requestExternalWalletViaConnector({
    request: { provider: account.externalProvider, method: "connect", args: { network: state.network } },
  });
  if (!response.success) return response;
  const addresses = relinkedAddresses(account, response.data as BridgeConnectResult, state.network);
  await walletStore.updateAccount(account.id, { addresses });
  await closeConnectorTab();
  return { success: true, data: null };
}

/**
 * Reject every still-pending dapp request that originated from a window
 * we're about to close. Called both on chrome.windows.onRemoved and on
 * the alarms-based GC sweep.
 */
/** How long the "Approved" checkmark stays up before the prompt window closes. */
const APPROVAL_DISMISS_MS = 1_500;

/**
 * Close a window we opened. `window.close()` from the page is a no-op
 * on Brave for these windows, so the service worker removes it.
 * Already-closed ids reject; that's fine.
 */
function closeOwnedWindow(windowId: number | undefined, delayMs = 0): void {
  if (typeof windowId !== "number" || windowId < 0 || !chrome.windows?.remove) return;
  const run = () => {
    void Promise.resolve()
      .then(() => chrome.windows.remove(windowId))
      .catch(() => {
        /* already closed */
      });
  };
  if (delayMs > 0) setTimeout(run, delayMs);
  else run();
}

/** A transfer that `claimId` isn't reporting on, and that may have been sent. */
function transferMayBeSent(req: PendingRequest, claimId: string | undefined): boolean {
  if (req.type !== "SEND_TRANSFER" && req.type !== "SEND_TOKEN_TRANSFER") return false;
  return req.inFlight?.submitting === true && req.inFlight.claimId !== claimId;
}

/** Nothing was signed for this claim, so what it counted against the spend cap is free again. */
async function refundUnsigned(claim: PendingRequest["inFlight"]): Promise<void> {
  // Stays counted when the wallet is locked: too much, never too little.
  if (claim?.refundable) await refundRequestSpend(claim.claimId).catch(() => undefined);
}

async function rejectAndCleanup(
  requestId: string,
  reason: string,
  opts: {
    closeWindow?: boolean;
    claimId?: string;
    code?: string;
    onlyIf?: (req: PendingRequest) => boolean;
  } = {},
): Promise<boolean> {
  // take(): when the window X, the GC sweep and a Reject click race,
  // only the first one answers the dapp.
  const pending = await pendingRequestsStore.take(requestId, opts.onlyIf);
  if (!pending) return false;
  // "Rejected" or "expired" would invite the dapp to send it again, and so
  // would a timeout code.
  answerRequest(
    pending,
    transferMayBeSent(pending, opts.claimId)
      ? {
          success: false,
          error:
            "Transfer status unknown: the wallet stopped before it finished, so it may have been sent. Check the wallet before retrying.",
        }
      : { success: false, error: reason, code: opts.code },
  );
  // Pending is gone before the window closes, so onRemoved does not
  // deliver a second rejection.
  if (opts.closeWindow !== false) closeOwnedWindow(pending.windowId);
  await refundUnsigned(pending.inFlight);
  return true;
}

function rejectIfOverdue(requestId: string): Promise<boolean> {
  return rejectAndCleanup(requestId, "Request expired", {
    code: TIMEOUT_ERROR_CODE,
    onlyIf: (req) => isPendingRequestOverdue(req, Date.now()),
  });
}

async function windowExists(windowId: number): Promise<boolean> {
  try {
    await chrome.windows.get(windowId);
    return true;
  } catch {
    return false;
  }
}

async function focusWindow(windowId: number): Promise<boolean> {
  try {
    await chrome.windows.update(windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Requests survive a service-worker restart (they're in
 * chrome.storage.session). On boot, answer the ones whose Approve
 * window closed while the worker was down, and the expired ones.
 */
async function sweepPendingRequestsOnBoot(): Promise<void> {
  await pendingRequestsStore.dropLegacyMap();
  for (const req of await pendingRequestsStore.list()) {
    if (await rejectIfOverdue(req.id)) continue;
    if (typeof req.windowId === "number" && !(await windowExists(req.windowId))) {
      await rejectAndCleanup(req.id, "User rejected the request");
    }
  }
}

export default defineBackground(() => {
  onWalletSelectionSaved(primeFunding.onWalletChange);
  startVaultHost({
    // The settings these read are encrypted, so a new worker gets them here.
    onUnlock: () => {
      void rescheduleAutoLock();
      void syncDiagnosticsFromStorage();
      void refreshPrimeBadgeNow();
    },
  });
  keystore.onLockChange((unlocked) => {
    invalidatePrimeReads();
    if (!unlocked) {
      primeFunding.wipe();
      void clearPrimeBadge();
    }
  });
  void clearPrimeBadge();
  walletStore.initialize();
  syncOpenAsFromStorage();

  chrome.action.onClicked.addListener(() => {
    // Synchronous: the click already blurred the wallet window. The
    // in-memory flag is set before the listener yields, so the blur
    // check cannot dismiss the window and have us open a second one.
    const suppressed = suppressWalletAutoClose();
    void (async () => {
      await suppressed;
      const saved = await readOpenAsPreference();
      const mode = saved ?? (await walletStore.getState()).openAs;
      if (mode === "sidepanel") return;
      await openOrFocusWalletWindow();
    })().catch((err) => {
      console.warn("[arch-wallet] could not open wallet window", err);
    });
  });
  // Not clearAll(): a worker restarted by the user's click on Approve,
  // or by the Approve window closing, must still find its request.
  void sweepPendingRequestsOnBoot().catch(() => undefined);

  // Install diagnostics in the SW realm. This realm is a different
  // JS context from the popup, so it needs its own boot-time apply +
  // its own global error handlers; popup state changes propagate
  // here via the storage-onChanged listener below.
  installGlobalErrorHandlers(self as unknown as EventTarget);
  syncDiagnosticsFromStorage();

  // Open the explorer for a broadcast tx when the user taps its
  // notification. Failure-mode notifications have no click entry,
  // so this is a no-op for those.
  installNotificationClickHandler();
  startProviderEvents();

  chrome.alarms.create(PENDING_GC_ALARM, { periodInMinutes: 1 });
  chrome.alarms.create(PRIME_BADGE_ALARM, { periodInMinutes: 1 });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.arch_wallet_keystore || changes[OPEN_AS_KEY]) {
      // Re-sync open-as in case the user toggled it from the UI.
      syncOpenAsFromStorage();
    }
    if (changes.arch_wallet_keystore) {
      // An account or network switch is one of these writes. The cache is keyed by both.
      invalidatePrimeBadge();
    }
    if (changes.arch_wallet_keystore || changes[PRIME_BADGE_ALERTS_KEY]) {
      void refreshPrimeBadgeNow();
    }
    if (changes.arch_wallet_state) {
      // Persisted Diagnostics toggles live in the plaintext state
      // blob alongside other Settings flags. Re-apply on every write
      // so a toggle change in the popup is reflected in this realm
      // by the time the next provider request comes through.
      syncDiagnosticsFromStorage();
    }
  });

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === AUTO_LOCK_ALARM) {
      await lockNow();
      return;
    }
    if (alarm.name === PENDING_GC_ALARM) {
      for (const req of await pendingRequestsStore.list()) await rejectIfOverdue(req.id);
    }
    if (alarm.name === PRIME_BADGE_ALARM) {
      await refreshPrimeBadgeNow();
    }
    if (alarm.name === connectorIdleAlarmName && connectorInFlight.size === 0) {
      await closeConnectorTab();
    }
  });

  if (chrome.idle?.onStateChanged) {
    chrome.idle.onStateChanged.addListener(async (state) => {
      if (state === "locked") {
        await onScreenLocked();
      } else if (state === "active") {
        await onUserActive();
      }
    });
  }

  if (chrome.windows?.onRemoved) {
    chrome.windows.onRemoved.addListener(async (windowId) => {
      void forgetWalletWindowId(windowId);
      if (connectorTab && connectorTab.windowId === windowId) {
        connectorTab = null;
        failConnectorInFlight(CONNECTOR_CLOSED);
      }
      const all = await pendingRequestsStore.list();
      for (const req of all) {
        if (req.windowId === windowId) {
          await rejectAndCleanup(req.id, "User rejected the request");
        }
      }
    });
  }

  chrome.runtime.onMessage.addListener(
    (message: any, sender, sendResponse: (r: any) => void) => {
      // SECURITY: reject any cross-extension message outright. The
      // chrome runtime allows other extensions to address us by ID; if
      // we don't filter, they can drive every code path below.
      if (!isOwnSender(sender)) {
        console.warn("[arch-wallet] dropping message from unknown sender", {
          senderId: sender?.id,
          ourId: chrome.runtime.id,
          messageType: message?.type,
        });
        sendResponse({ id: message?.id, success: false, error: "Sender not authorized" });
        return false;
      }

      // --- Internal messages from the Approve popup / side panel ---
      // These all mutate state on the user's behalf (consenting to a
      // dapp request) so they MUST originate from our own UI, never
      // from a content script. `isInternalUiSender` enforces that.

      if (message?.type === VAULT_MESSAGE) {
        answerVaultRequest(message, isInternalUiSender(sender), sender.tab?.windowId)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: errorToMessage(err) }));
        return true;
      }

      if (message?.type === "GET_PENDING_REQUEST") {
        if (!isInternalUiSender(sender)) {
          sendResponse(null);
          return false;
        }
        (async () => {
          const req = await pendingRequestsStore.get(message.requestId);
          if (!req) return null;
          // A request opened while locked was let through on the
          // connected-origins index; now that the page is past Unlock,
          // confirm against the decrypted connectedSites.
          if (!(await recheckDeferredSiteAccess(req, siteAccessDeps))) {
            // Keep the window: the page shows "no longer available".
            await rejectAndCleanup(req.id, "Site not connected", { closeWindow: false });
            return null;
          }
          return req;
        })().then(
          (req) => sendResponse(req),
          () => sendResponse(null),
        );
        return true;
      }

      if (message?.type === "CLAIM_REQUEST" || message?.type === "RELEASE_REQUEST") {
        if (!isInternalUiSender(sender) || typeof message.claimId !== "string") {
          sendResponse({ ok: false, reason: "unavailable" });
          return false;
        }
        const { requestId, claimId } = message;
        (message.type === "CLAIM_REQUEST"
          ? pendingRequestsStore.claim(requestId, claimId, message.submitting === true)
          : pendingRequestsStore.release(requestId, claimId).then(refundUnsigned).then(() => ({ ok: true }))
        )
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, reason: "unavailable" }));
        return true;
      }

      // This context's log, for an error report built on a wallet page.
      if (message?.type === GET_RECENT_LOGS_MESSAGE) {
        sendResponse({ logs: isInternalUiSender(sender) ? getRecentLogs() : [] });
        return false;
      }

      if (message?.type === "USER_ACTIVE") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false });
          return false;
        }
        void onUserActive();
        sendResponse({ ok: true });
        return false;
      }

      if (message?.type === PRIME_GET_PORTFOLIO_MESSAGE) {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        (async () => {
          if (!(await keystore.isUnlocked())) {
            await clearPrimeBadge();
            return { ok: false, error: "Wallet locked" };
          }
          const state = await walletStore.getState();
          const account = state.accounts.find((a) => a.id === state.activeAccountId);
          const isCurrent = capturePrimeBadgeEpoch();
          const snapshot = await primeClient.getPortfolio({
            network: state.network,
            publicKeyHex: account?.publicKeyHex,
            archAddress: account?.archAddress,
            force: message.force === true,
          });
          const badge = snapshot.status === "ok" ? evaluatePrimeHealth(snapshot.account).badge : "none";
          await commitPrimeBadge(badge, { accountId: account?.id, isCurrent }, primeBadgeDeps);
          if (!(await keystore.isUnlocked())) return { ok: false, error: "Wallet locked" };
          return { ok: true, data: snapshot };
        })()
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, error: "Could not load Arch Prime portfolio right now." }));
        return true;
      }

      if (message?.type === PRIME_FUND_MESSAGE) {
        const refused = { ok: false, error: { code: "rejected" } };
        if (!isInternalUiSender(sender)) {
          sendResponse(refused);
          return false;
        }
        // A window opened for a site's request may only sign within that site's spend caps.
        signFromWindow(
          sender.tab?.windowId,
          () => primeFunding.answer(message),
          (response) => response.ok && message.method === "confirm",
        )
          .then(sendResponse)
          .catch(() => sendResponse(refused));
        return true;
      }

      if (message?.type === PRIME_REFRESH_BADGE_MESSAGE) {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        refreshPrimeBadgeNow(message.force === true)
          .then((badge) => sendResponse({ ok: true, badge }))
          .catch(() => sendResponse({ ok: false, badge: "none" }));
        return true;
      }

      if (message?.type === "EXTERNAL_WALLET_REQUEST") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ success: false, error: "Not authorized" });
          return false;
        }
        const run = () => requestExternalWalletViaConnector(message);
        (isSigningBridgeMethod(message.request?.method)
          ? signFromWindow(sender.tab?.windowId, run, (response) => response.success)
          : run()
        )
          .then(sendResponse)
          .catch((err) => {
            sendResponse({
              success: false,
              code: isTimeoutError(err) ? TIMEOUT_ERROR_CODE : "PROVIDER_ERROR",
              error: err?.message || "External wallet request failed",
            } satisfies BridgeResponse);
          });
        return true;
      }

      // Runs here rather than in the page: opening the connector
      // focuses another window, which closes the toolbar popup.
      if (message?.type === "RELINK_EXTERNAL_ADDRESSES") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ success: false, error: "Not authorized" });
          return false;
        }
        relinkExternalAddresses(String(message.accountId ?? ""))
          .then(sendResponse)
          .catch((err) => {
            sendResponse({
              success: false,
              code: err instanceof BridgeError ? err.code : isTimeoutError(err) ? TIMEOUT_ERROR_CODE : "PROVIDER_ERROR",
              error: err?.message || "Couldn't reconnect the wallet",
            } satisfies BridgeResponse);
          });
        return true;
      }

      if (message?.type === "CLOSE_EXTERNAL_CONNECTOR") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        closeConnectorTab().finally(() => sendResponse({ ok: true }));
        return true;
      }

      // Brave ignores window.close() on windows we created. The page
      // asks us to remove its own window; the id comes from the sender,
      // not the message body.
      if (message?.type === SHOULD_CLOSE_WALLET_WINDOW_MESSAGE) {
        if (!isInternalUiSender(sender)) {
          sendResponse({ close: false });
          return false;
        }
        walletDismissAllowed().then(
          (close) => sendResponse({ close }),
          () => sendResponse({ close: false }),
        );
        return true;
      }

      if (message?.type === CLOSE_THIS_WINDOW_MESSAGE) {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        const windowId = sender.tab?.windowId;
        if (typeof windowId !== "number") {
          sendResponse({ ok: false, error: "No window" });
          return false;
        }
        void Promise.resolve()
          .then(() => chrome.windows.remove(windowId))
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      if (message?.type === "APPROVE_CONNECT") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        (async () => {
          // SECURITY: bind the approval to a real pending CONNECT
          // request and take the origin from the STORED request (which
          // we derived from the dapp's tab URL at request time), never
          // from the approval message. Otherwise a stray/forged
          // APPROVE_CONNECT could connect an attacker-chosen origin.
          // Claim atomically via `take()` so concurrent approve/reject/GC
          // cannot connect or answer the same request twice.
          const pending = await pendingRequestsStore.take(
            message.requestId,
            (req) => req.type === "CONNECT",
          );
          if (!pending) {
            sendResponse({ ok: false, error: "No matching pending connect request" });
            return;
          }
          const origin = pending.origin;
          try {
            // Prefer the explicit internal WalletAccount id sent by the
            // approval popup. Older popup builds (pre-fix) only sent the
            // btcAddress under `account.address`, which would silently
            // mis-store as the site's accountId and break GET_ACCOUNT on
            // every subsequent page load -- so we accept the legacy field
            // as a fallback and self-heal it below.
            const explicitId: string | undefined = message.accountId;
            const legacyAddress: string | undefined = message.account?.address;
            let accountId = explicitId || "";
            if (!accountId && legacyAddress) {
              const state = await walletStore.getState();
              const match = state.accounts.find((a) => a.btcAddress === legacyAddress);
              accountId = match?.id ?? "";
            }
            await walletStore.connectSite(origin, {
              origin,
              name: message.dappName,
              iconUrl: message.iconUrl,
              connectedAt: Date.now(),
              accountId,
              // Undefined unless the approval explicitly set permissions:
              // connectSite then keeps the origin's stored permissions
              // instead of resetting them. The caps it keeps either way.
              permissions: message.permissions,
            });
            const { network } = await walletStore.getState();
            answerRequest(pending, {
              success: true,
              data: message.account && { ...message.account, network },
            });
            closeOwnedWindow(pending.windowId, APPROVAL_DISMISS_MS);
            sendResponse({ ok: true });
          } catch (err) {
            const reason = err instanceof Error ? err.message : "Failed to connect site";
            answerRequest(pending, {
              success: false,
              error: reason,
            });
            sendResponse({ ok: false, error: reason });
          }
        })();
        return true;
      }

      if (message?.type === "APPROVE_REQUEST") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        (async () => {
          // SECURITY: only deliver a result for a request that is
          // actually pending. Claim atomically via `take()` so concurrent
          // approve/reject/window-close/GC can only answer the dapp once.
          // The result must come from the page that claimed the request,
          // and only for one that passed the site's spend caps.
          const pending = await pendingRequestsStore.take(
            message.requestId,
            (req) => req.inFlight?.authorized === true && req.inFlight.claimId === message.claimId,
          );
          if (!pending) {
            sendResponse({ ok: false, error: "No matching pending request" });
            return;
          }
          answerRequest(pending, {
            success: true,
            data: message.result,
          });
          // `keepOpen`: the window is following a submitted transfer and
          // closes itself (or the user closes it) once that resolves.
          if (message.keepOpen !== true) closeOwnedWindow(pending.windowId, APPROVAL_DISMISS_MS);
          sendResponse({ ok: true });
        })().catch(() => sendResponse({ ok: false, error: "Could not deliver the approval" }));
        return true;
      }

      if (message?.type === "REJECT_REQUEST") {
        if (!isInternalUiSender(sender)) {
          sendResponse({ ok: false, error: "Not authorized" });
          return false;
        }
        rejectAndCleanup(
          message.requestId,
          typeof message.reason === "string" ? message.reason : "User rejected the request",
          {
            closeWindow: message.keepOpen !== true,
            claimId: message.claimId,
            // Once another page is submitting it, only that page can answer.
            onlyIf: (req) => !req.inFlight?.submitting || req.inFlight.claimId === message.claimId,
          },
        )
          .then((ok) => sendResponse({ ok }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      // --- Provider messages from content scripts ---
      // These MUST come from a tab (sender.tab is set), not from
      // another extension page (extension page messages should be the
      // internal handlers above).
      if (!sender.tab?.id || !sender.tab?.url) {
        sendResponse({ id: message?.id, success: false, error: "Provider messages require a tab context" });
        return false;
      }
      handleProviderRequest(message, sender)
        .then(sendResponse)
        .catch((err) => {
          sendResponse({
            id: message?.id,
            success: false,
            error: err?.message || "Internal error",
            ...(isTimeoutError(err) && { code: TIMEOUT_ERROR_CODE }),
          });
        });
      return true;
    },
  );

  chrome.runtime.onInstalled.addListener((details) => {
    syncOpenAsFromStorage();
    if (details.reason === "install" || details.reason === "update") {
      injectBridgeIntoOpenTabs().catch(() => undefined);
    }
  });

  async function openApprovalPopup(req: PendingRequest): Promise<number | undefined> {
    const url = chrome.runtime.getURL(`/popup.html#/approve/${req.id}`);
    const bounds = await readPopupBounds();
    const win = await chrome.windows.create({
      url,
      type: "popup",
      width: bounds.width,
      height: bounds.height,
      focused: true,
    });
    return win?.id;
  }

  /**
   * Store the request, then open its Approve window. Stored first so
   * the page never asks for a request that isn't there yet.
   */
  async function storeAndOpenApproval(req: PendingRequest): Promise<void> {
    const saved = await pendingRequestsStore.set(req);
    if (!saved) {
      throw new Error("Could not store pending request");
    }
    let windowId: number | undefined;
    try {
      windowId = await openApprovalPopup(req);
    } catch (err) {
      await pendingRequestsStore.remove(req.id);
      throw err;
    }
    if (typeof windowId !== "number") return;
    const stored = await pendingRequestsStore.update(req.id, { windowId });
    if (!stored) {
      // Answered while the window was opening (lock, GC).
      closeOwnedWindow(windowId);
    } else if (!(await windowExists(windowId))) {
      // Closed before onRemoved could match it to this request.
      await rejectAndCleanup(req.id, "User rejected the request");
    }
  }

  const connectRequests = createConnectRequests({
    store: pendingRequestsStore,
    openApproval: storeAndOpenApproval,
    focusWindow,
  });

  async function handleProviderRequest(msg: any, sender: chrome.runtime.MessageSender) {
    // Origin derivation: only from sender.tab.url. We already
    // rejected non-tab senders above, so `sender.tab.url` is the
    // authoritative source. Do NOT fall back to `sender.url` because
    // for cross-extension messages that field would be attacker-set
    // (and we've rejected those above, but keep this defensive).
    const tabUrl = sender.tab?.url ?? "";
    if (!tabUrl) {
      return { id: msg?.id, success: false, error: "Missing tab origin" };
    }
    const origin = new URL(tabUrl).origin;
    const sourceTabId = sender.tab?.id;
    const dappName = sender.tab?.title;
    const dappIconUrl = sender.tab?.favIconUrl;

    switch (msg?.type) {
      case "PING": {
        return { id: msg.id, success: true, data: { ok: true } };
      }
      case "GET_ACCOUNT": {
        if (!(await keystore.isUnlocked())) {
          return { id: msg.id, success: false, error: "Wallet locked" };
        }
        // SECURITY: previously we returned address/pubkey to ANY site
        // the extension was injected into (which is `<all_urls>`).
        // Connecting requires user consent; identity reads must too,
        // otherwise every banking/healthcare/etc. site fingerprints
        // the user's wallet without opt-in.
        const connected = await walletStore.isSiteConnected(origin);
        if (!connected) {
          return { id: msg.id, success: false, error: "Site not connected" };
        }
        const account = await walletStore.getAccountForOrigin(origin);
        if (!account) return { id: msg.id, success: false, error: "No active account" };
        // Return the address for the active network: re-encoded for an
        // Arch-held key, and for a linked wallet only an address that
        // wallet itself returned on this network.
        const { network } = await walletStore.getState();
        const data = toProviderAccount(account, network);
        if (!data) {
          return { id: msg.id, success: false, error: "This account has no address on the current network" };
        }
        return { id: msg.id, success: true, data };
      }

      case "GET_BALANCE": {
        // Same consent as GET_ACCOUNT, plus the site's "Read state" toggle.
        if (!(await keystore.isUnlocked())) {
          return { id: msg.id, success: false, error: "Wallet locked" };
        }
        if (!(await walletStore.isSiteConnected(origin))) {
          return { id: msg.id, success: false, error: "Site not connected" };
        }
        const permissions = await walletStore.getSitePermissions(origin);
        if (!permissions || permissions.readState === false) {
          return { id: msg.id, success: false, error: "This site isn't allowed to read the balance" };
        }
        const account = await walletStore.getAccountForOrigin(origin);
        if (!account) return { id: msg.id, success: false, error: "No active account" };
        return { id: msg.id, success: true, data: await readProviderBalance(account, getIndexer) };
      }

      case "CONNECT": {
        const sealed = await keystore.isSealed();
        if (!sealed) return { id: msg.id, success: false, error: "Wallet not initialized" };

        // MetaMask-style: keep CONNECT pending and open Approve even when
        // locked. App.tsx gates locked → Unlock first, then the same
        // `/approve/:id` route renders Connect after unlock — no "Try again"
        // round-trip through the dapp. Always open Approve (including
        // returning sites) so the in-approve network switcher is reachable.
        const reqId = await connectRequests.request({
          id: genId(),
          type: "CONNECT",
          origin,
          dappName,
          dappIconUrl,
          createdAt: Date.now(),
          sourceTabId,
        });

        return { id: msg.id, success: false, error: "__PENDING__", requestId: reqId };
      }

      case "DISCONNECT": {
        await walletStore.disconnectSite(origin);
        return { id: msg.id, success: true };
      }

      case "SEND_TRANSFER":
      case "SEND_TOKEN_TRANSFER":
      case "SIGN_MESSAGE":
      case "SIGN_ARCH_MESSAGE_HASH":
      case "SIGN_PSBT": {
        if (!(await keystore.isSealed())) {
          return { id: msg.id, success: false, error: "Wallet not initialized" };
        }
        // Locked is OK — open Approve; Unlock renders first, then the
        // sign/send card (same pending-request flow as CONNECT).
        // connectedSites is encrypted, so while locked this asks the
        // connected-origins index and re-checks after unlock
        // (GET_PENDING_REQUEST). A site not in the index is refused
        // exactly as when unlocked.
        const access = await resolveSiteAccess(origin, siteAccessDeps);
        if (access === "not-connected") return { id: msg.id, success: false, error: "Site not connected" };

        // Sanity-check the SIGN_ARCH_MESSAGE_HASH payload BEFORE opening
        // the popup so a malformed dapp request fails fast and the user
        // never sees a useless prompt. We require exactly 64 lowercase
        // hex chars (32-byte SanitizedMessage hash). Anything else --
        // wrong length, non-hex, mixed case -- is dapp programmer error.
        if (msg.type === "SIGN_ARCH_MESSAGE_HASH") {
          const hex = (msg as any).payload?.messageHashHex;
          if (typeof hex !== "string" || !/^[0-9a-f]{64}$/.test(hex)) {
            return {
              id: msg.id,
              success: false,
              error:
                "SIGN_ARCH_MESSAGE_HASH requires payload.messageHashHex = 64 lowercase hex chars (32-byte hash)",
            };
          }
        }
        if (msg.type === "SEND_TRANSFER" && parseU64DecimalString((msg as any).payload?.lamports) === null) {
          return {
            id: msg.id,
            success: false,
            error: "SEND_TRANSFER requires payload.lamports = decimal digit string between 0 and 2^64-1",
          };
        }
        if (msg.type === "SEND_TOKEN_TRANSFER" && parseU64DecimalString((msg as any).payload?.amount) === null) {
          return {
            id: msg.id,
            success: false,
            error: "SEND_TOKEN_TRANSFER requires payload.amount = decimal digit string between 0 and 2^64-1",
          };
        }

        // Per-origin permissions.
        //
        // SECURITY POSTURE (2026-05): the previous scaffold computed
        // `allowsAuto` and stamped it onto every PendingRequest, but
        // never actually consumed it. The popup-bypass path that would
        // have honored the flag was never wired, leaving a footgun: a
        // future change that connects the popup-skip path would
        // instantly become a silent-sign vector for any dapp that ever
        // received an auto-approve permission.
        //
        // We now compute `allowsAuto` ONLY for telemetry/UX hinting in
        // the popup ("This site has auto-approve enabled — Approve in
        // one click") and never persist it as a directive. Silent
        // signing requires a separate, deliberate code path with its
        // own re-auth gate; until that exists, no message-type can
        // bypass the approval popup.
        const permissions = await walletStore.getSitePermissions(origin);
        const allowsAuto =
          permissions &&
          ((msg.type === "SIGN_MESSAGE" && permissions.signMessage) ||
            (msg.type === "SIGN_ARCH_MESSAGE_HASH" &&
              permissions.signArchMessageHash) ||
            (msg.type === "SIGN_PSBT" && permissions.signPsbt) ||
            ((msg.type === "SEND_TRANSFER" || msg.type === "SEND_TOKEN_TRANSFER") &&
              permissions.sendTransfer));

        const reqId = genId();
        const req: PendingRequest = {
          id: reqId,
          type: msg.type,
          origin,
          payload: msg.payload,
          dappName,
          dappIconUrl,
          createdAt: Date.now(),
          sourceTabId,
          // UI-only hint; the background NEVER acts on this flag
          // (popup is always opened above via `openApprovalPopup`).
          autoApproveAllowed: !!allowsAuto,
          siteCheckDeferred: access === "connected-locked",
        };
        await storeAndOpenApproval(req);

        return { id: msg.id, success: false, error: "__PENDING__", requestId: reqId };
      }

      default:
        return { id: msg.id, success: false, error: `Unknown message type: ${msg?.type}` };
    }
  }
});
