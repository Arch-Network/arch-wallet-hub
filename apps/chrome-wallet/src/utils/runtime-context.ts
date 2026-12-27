/** The side panel and toolbar share the wallet, but only a tab can
 * reliably host both WebAuthn and flows that switch focus to another app. */
export function isInSidePanel(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.mode === "sidepanel";
}

export function isInToolbarPopup(): boolean {
  if (typeof chrome === "undefined" || !chrome.extension?.getViews) return true;
  return chrome.extension.getViews({ type: "popup" }).includes(window);
}

export async function survivesFocusLoss(): Promise<boolean> {
  if (isInSidePanel()) return true;
  try {
    return Boolean(await chrome.tabs?.getCurrent?.());
  } catch {
    return false;
  }
}

export async function isInStandalonePopupWindow(): Promise<boolean> {
  return !isInSidePanel() && await survivesFocusLoss();
}

export async function reopenForExternalSigning(path: string): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.tabs || await survivesFocusLoss()) return false;
  await openWalletPopup({ path });
  return true;
}

export type OpenWalletPopupOpts = {
  /** Path within the popup, e.g. `/swap` or `/dashboard`. */
  path: string;
  /** Optional query params appended after the hash path. */
  query?: Record<string, string | number | undefined | null>;
};

/**
 * Build the `popup.html` URL HashRouter expects for a given path +
 * query. Exposed for tests; production callers use `openWalletPopup`.
 */
export function buildPopupUrl(opts: OpenWalletPopupOpts): string {
  const params = new URLSearchParams();
  if (opts.query) {
    for (const [key, value] of Object.entries(opts.query)) {
      if (value === undefined || value === null) continue;
      params.set(key, String(value));
    }
  }
  const queryString = params.toString();
  const suffix = queryString ? `?${queryString}` : "";
  const normalisedPath = opts.path.startsWith("/") ? opts.path : `/${opts.path}`;
  return chrome.runtime.getURL(`/popup.html#${normalisedPath}${suffix}`);
}

/** A tab survives focus moving to the provider or hosted passkey page. */
export async function openWalletPopup(opts: OpenWalletPopupOpts): Promise<void> {
  await chrome.tabs.create({ url: buildPopupUrl(opts), active: true });
}
