import { chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EXTENSION_DIR = path.join(APP_ROOT, ".output", "chrome-mv3");
export const PASSWORD = "e2e-test-password";

/** The built extension in a fresh Chromium profile. */
export function launchExtension(colorScheme: "light" | "dark" = "light"): Promise<BrowserContext> {
  return chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), "arch-wallet-e2e-")), {
    headless: true,
    channel: "chromium",
    colorScheme,
    viewport: { width: 400, height: 640 },
    args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
  });
}

export async function extensionId(context: BrowserContext): Promise<string> {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker");
  return new URL(worker.url()).host;
}

export async function openDapp(context: BrowserContext, surface: "tab" | "toolbar" = "tab"): Promise<Page> {
  // Tests using Page locators exercise the side panel preference's tab fallback.
  // Toolbar tests inspect the action view directly, since it has no Page.
  if (surface === "tab") {
    const worker = context.serviceWorkers()[0];
    await worker.evaluate(() => chrome.storage.local.set({ arch_wallet_open_as: "sidepanel" }));
    await expect.poll(() => worker.evaluate(() => chrome.action.getPopup({}))).toBe("");
  }
  const dapp = await context.newPage();
  await dapp.route("https://e2e-dapp.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>E2E dapp</title>" }),
  );
  await dapp.goto("https://e2e-dapp.test/");
  await expect.poll(() => dapp.evaluate(() => Boolean((window as any).arch))).toBe(true);
  return dapp;
}

/** Call the service worker's wallet-vault.ts as a wallet page does. */
export function callVault(page: Page, method: string, ...args: unknown[]): Promise<any> {
  return page.evaluate(
    (message) => chrome.runtime.sendMessage(message),
    { type: "WALLET_VAULT", method, args },
  );
}

/** Stop the service worker, as Chrome does to reclaim memory. The next message starts a new one. */
export async function stopServiceWorker(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const stopped = new Promise<void>((resolve) =>
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
      if (versions.some((v) => v.runningStatus === "stopped")) resolve();
    }),
  );
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await stopped;
  await cdp.detach();
}

/** Replace the extension's storage with `state` sealed under {@link PASSWORD}. */
export async function writeKeystore(page: Page, state: object, unlocked: boolean): Promise<void> {
  // Drops the key of the keystore being replaced.
  await callVault(page, "lock");
  await page.evaluate(
    async ({ state, password }) => {
      const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const passwordKey = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveKey"],
      );
      const key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
        passwordKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          key,
          new TextEncoder().encode(JSON.stringify(state)),
        ),
      );
      const preference = await chrome.storage.local.get("arch_wallet_open_as");
      await chrome.storage.local.clear();
      await chrome.storage.local.set(preference);
      await chrome.storage.session.clear();
      await chrome.storage.local.set({
        arch_wallet_keystore: {
          schema: 2,
          salt: b64(salt),
          iv: b64(iv),
          ciphertext: b64(ciphertext),
          iterations: 600_000,
          createdAt: 0,
          updatedAt: 0,
        },
        arch_wallet_install_id: "e2e-install",
      });
    },
    { state, password: PASSWORD },
  );
  if (unlocked) expect(await callVault(page, "unlock", PASSWORD)).toMatchObject({ ok: true });
}
