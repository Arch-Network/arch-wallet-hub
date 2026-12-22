import { PRIME_BADGE_ALERTS_KEY } from "./types";

/**
 * Margin health badge alert preference. Stored in chrome.storage.local
 * (default true) so the service worker and Settings UI can read it without
 * touching the encrypted vault schema.
 */
export async function readPrimeBadgeAlertsEnabled(): Promise<boolean> {
  try {
    const res = await chrome.storage.local.get(PRIME_BADGE_ALERTS_KEY);
    const val = res?.[PRIME_BADGE_ALERTS_KEY];
    return typeof val === "boolean" ? val : true;
  } catch {
    return true;
  }
}

export async function writePrimeBadgeAlertsEnabled(enabled: boolean): Promise<void> {
  try {
    await chrome.storage.local.set({ [PRIME_BADGE_ALERTS_KEY]: Boolean(enabled) });
  } catch {
    /* best effort */
  }
}
