/**
 * Open `url` in a small window of its own and return its tab id.
 *
 * Approvals and the hosted passkey page both have to survive a focus change,
 * which the toolbar popup does not. Callers track, focus and close them by tab
 * id: closing the only tab closes the window, and if the browser can't open a
 * popup window the same id names an ordinary tab in the user's own window.
 */
export async function openSmallWindow(
  url: string,
  { width, height }: { width: number; height: number },
): Promise<number | undefined> {
  try {
    if (chrome.windows?.create) {
      const win = await chrome.windows.create({ url, type: "popup", focused: true, width, height });
      const tabId = win?.tabs?.[0]?.id;
      if (tabId !== undefined) return tabId;
      // Nothing to track it by, so don't leave it behind.
      if (win?.id !== undefined) await chrome.windows.remove(win.id).catch(() => {});
    }
  } catch {
    /* popup windows are unavailable; open a tab instead */
  }
  return (await chrome.tabs.create({ url, active: true })).id;
}
