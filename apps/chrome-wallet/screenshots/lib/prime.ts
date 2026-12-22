import type { Page } from "@playwright/test";

import type { CanvasTheme } from "./composite";
import type { StorageSeed } from "./seed";

const THEME_STORAGE_KEY = "arch_wallet_theme"; // src/utils/theme.ts

/** Reset extension storage and inject the seed for this screen. */
export async function primePage(
  page: Page,
  url: string,
  theme: CanvasTheme,
  seed: StorageSeed | undefined,
): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ local, session, password }) => {
    const callVault = (method: string, ...args: string[]) =>
      chrome.runtime.sendMessage({ type: "WALLET_VAULT", method, args });
    // The service worker may still hold the previous screen's key.
    await callVault("lock");
    await chrome.storage.local.clear();
    if (chrome.storage.session) await chrome.storage.session.clear();
    await chrome.storage.local.set(local);
    if (session) await chrome.storage.session.set(session);
    if (password) await callVault("unlock", password);
  }, { local: { [THEME_STORAGE_KEY]: theme, ...seed?.local }, session: seed?.session, password: seed?.password });
  await page.emulateMedia({ colorScheme: theme });
}
