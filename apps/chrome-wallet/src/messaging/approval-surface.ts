import type { PendingRequest } from "./types";
import type { WalletAccount } from "../state/types";
import { pendingRequestsStore } from "./pending-requests";
import { readPopupBounds } from "../utils/popup-bounds";
import { openSmallWindow } from "../utils/small-window";

/**
 * Clicking anywhere else closes the toolbar popup, which rejects the request.
 * So signing that can send the user elsewhere gets a window of its own: a code
 * sent by email, a passkey prompt or a linked wallet. While the wallet is locked
 * the signer isn't known yet, so that gets one too. Connecting only ever takes
 * the password, so it stays in the toolbar.
 */
export function approvalNeedsWindow(
  type: PendingRequest["type"],
  unlocked: boolean,
  signer: Pick<WalletAccount, "kind" | "authMethod"> | null,
  /** The signer can sign without a new email code. */
  sessionLive: boolean,
): boolean {
  if (type === "CONNECT") return false;
  if (!unlocked || !signer || signer.kind === "external") return true;
  if (signer.authMethod === "email") return !sessionLive;
  return signer.authMethod === "passkey" || signer.authMethod === "wallet";
}

/** Time to read a request in before the session it would be signed with ends. */
export const APPROVAL_SESSION_SPARE_MS = 5 * 60_000;

export const APPROVAL_PORT = "arch-wallet-approval:";

export function approvalUrl(id: string): string {
  return chrome.runtime.getURL(`/popup.html#/approve/${id}`);
}

/** True on the Approve screen of a connect request, which never signs. */
export async function isConnectApproval(hash: string): Promise<boolean> {
  const id = /^#\/approve\/([^/?]+)/.exec(hash)?.[1];
  if (!id) return false;
  return (await pendingRequestsStore.get(id).catch(() => null))?.type === "CONNECT";
}

export async function isApprovalTab(req: PendingRequest): Promise<boolean> {
  if (req.approvalTabId === undefined) return false;
  const tab = await chrome.tabs.get(req.approvalTabId).catch(() => undefined);
  if (!tab) return false;
  const expected = approvalUrl(req.id);
  if (tab.pendingUrl || tab.url) return (tab.pendingUrl || tab.url) === expected;
  // Chrome hides extension URLs from tabs.get without the tabs permission.
  // Only close a document the runtime still identifies as this approval.
  const contexts = await chrome.runtime.getContexts({ tabIds: [req.approvalTabId] });
  return contexts.some((ctx) => ctx.frameId === 0 && ctx.documentUrl === expected);
}

/** Reserve the action for one request across browser windows. Store first so
 * even an immediately mounted popup can find the matching source tab. */
export async function presentApproval(req: PendingRequest, needsWindow: boolean): Promise<void> {
  if (!await pendingRequestsStore.set(req)) throw new Error("Could not store pending request");
  try {
    if (!needsWindow && req.sourceTabId !== undefined && chrome.action.openPopup) {
      const tab = await chrome.tabs.get(req.sourceTabId);
      if (tab.active && await chrome.action.getPopup({ tabId: req.sourceTabId }) &&
          await pendingRequestsStore.reserveToolbar(req.id, tab.windowId)) {
        try {
          await chrome.action.openPopup({ windowId: tab.windowId });
          return;
        } catch {
          // A disabled or busy action cannot host the request.
          if (!await pendingRequestsStore.update(req.id, { toolbarWindowId: undefined })) return;
        }
      }
    }
    const tabId = await openSmallWindow(approvalUrl(req.id), await readPopupBounds());
    if (tabId === undefined) throw new Error("Could not open the approval window");
    const stored = await pendingRequestsStore.update(req.id, { approvalTabId: tabId });
    if (!stored) {
      if (await isApprovalTab({ ...req, approvalTabId: tabId })) await chrome.tabs.remove(tabId);
      throw new Error("Approval no longer available");
    }
    // A newly created tab may still be blank until its first navigation commits.
    // Check existence now and verify document ownership before any later close.
    await chrome.tabs.get(tabId);
  } catch (error) {
    await pendingRequestsStore.remove(req.id);
    throw error;
  }
}

export async function toolbarApproval(): Promise<PendingRequest | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  return (await pendingRequestsStore.list()).find((req) =>
    req.sourceTabId === tab.id && req.toolbarWindowId === tab.windowId && !req.toolbarBound);
}
