import { useEffect, useState } from "react";
import { PENDING_REQUEST_KEY_PREFIX, pendingRequestsStore } from "../messaging/pending-requests";
import type { PendingRequest } from "../messaging/types";
import { hostnameFromOrigin } from "../utils/phishing";

/** Requests left waiting in a tab: what the number on the toolbar icon counts. */
export default function PendingApprovalBar() {
  const [waiting, setWaiting] = useState<PendingRequest[]>([]);

  useEffect(() => {
    let current = true;
    const read = () =>
      void pendingRequestsStore.list().then((all) => {
        if (current) setWaiting(all.filter((r) => r.approvalTabId !== undefined).sort((a, b) => a.createdAt - b.createdAt));
      });
    const onChanged = (changes: object, area: string) => {
      if (area === "session" && Object.keys(changes).some((key) => key.startsWith(PENDING_REQUEST_KEY_PREFIX))) read();
    };
    read();
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      current = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const [next] = waiting;
  if (!next) return null;
  const site = hostnameFromOrigin(next.origin) || "A site";
  return (
    <button
      type="button"
      className="pending-approval"
      onClick={async () => {
        const tab = await chrome.tabs.update(next.approvalTabId!, { active: true }).catch(() => undefined);
        if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      }}
    >
      <span>{waiting.length > 1 ? `${waiting.length} requests are waiting for you` : `${site} is waiting for you`}</span>
      <strong>Review</strong>
    </button>
  );
}
