import type { BadgeActionApi } from "../prime/badge";
import { PENDING_REQUEST_KEY_PREFIX, pendingRequestsStore } from "./pending-requests";

const BADGE_COLOR = "#ff5e00";

/** Requests waiting, as last counted. While there are any, the badge is theirs. */
let waiting = 0;

/** The toolbar badge for everything else: held back while requests are waiting. */
export const sharedBadgeAction: BadgeActionApi = {
  setBadgeText: (details) => (waiting > 0 ? undefined : chrome.action.setBadgeText(details)),
  setBadgeBackgroundColor: (details) => (waiting > 0 ? undefined : chrome.action.setBadgeBackgroundColor(details)),
  setBadgeTextColor: (details) => (waiting > 0 ? undefined : chrome.action.setBadgeTextColor?.(details)),
};

async function countApprovals(onEmpty: () => void): Promise<void> {
  const before = waiting;
  waiting = (await pendingRequestsStore.list()).length;
  if (waiting === before || !chrome.action?.setBadgeText) return;
  if (waiting === 0) {
    await chrome.action.setBadgeText({ text: "" });
    onEmpty();
    return;
  }
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR }),
    chrome.action.setBadgeTextColor?.({ color: "#ffffff" }),
    chrome.action.setBadgeText({ text: String(waiting) }),
  ]);
}

/**
 * Show how many requests are waiting for an answer on the toolbar icon, so one
 * left in a tab isn't forgotten. `onEmpty` puts back whatever else the badge says.
 */
export function startApprovalBadge(onEmpty: () => void): void {
  // Badge updates are best-effort.
  const update = () => void countApprovals(onEmpty).catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && Object.keys(changes).some((key) => key.startsWith(PENDING_REQUEST_KEY_PREFIX))) update();
  });
  update();
}
