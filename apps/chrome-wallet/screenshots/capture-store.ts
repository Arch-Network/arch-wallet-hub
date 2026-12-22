/**
 * The committed Chrome Web Store screenshots in store-assets/: real popup
 * renders of a mainnet fixture wallet, framed with a headline.
 */
import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EXTENSION_DIR, extensionId } from "../e2e/harness";
import type { CanvasTheme } from "./lib/composite";
import { coingeckoResponse } from "./lib/fixtures";
import { primePage } from "./lib/prime";
import { makeDeterministicWalletSeed, type StorageSeed } from "./lib/seed";
import {
  STORE_ACCOUNT,
  STORE_ARCH_RECIPIENT,
  STORE_ARCH_SEND_AMOUNT,
  storeResponse,
} from "./lib/store-fixtures";
import { renderTile, type TileCopy } from "./lib/store-tile";

const STORE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "store-assets");

interface StoreShot {
  file: string;
  theme: CanvasTheme;
  route: string;
  /** Popup window height; the width is always 400. */
  height?: number;
  copy: TileCopy;
  /** Bring the screen to the state shown, and wait until it is there. */
  prepare: (page: Page) => Promise<void>;
}

async function showHome(page: Page): Promise<void> {
  await expect(page.locator(".balance-amount")).toContainText("$");
  await expect(page.getByText("Arch USD")).toBeVisible();
}

/** Home scrolled to the asset list, so every holding behind the total shows. */
async function showAssets(page: Page): Promise<void> {
  await showHome(page);
  // Rows still loading below would shift the list after the scroll.
  await expect(page.getByText("Sent ARCH")).toBeVisible();
  await page.getByText("Assets", { exact: true }).evaluate((title) => title.scrollIntoView({ block: "start" }));
}

async function showSendReview(page: Page): Promise<void> {
  await page.locator(".send-asset-card", { hasText: "Native gas token" }).click();
  await page.locator("#send-recipient").fill(STORE_ARCH_RECIPIENT);
  await page.locator("#send-amount").fill(STORE_ARCH_SEND_AMOUNT);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("button", { name: "Confirm & Sign" })).toBeVisible();
  await page.getByRole("heading", { name: "Review" }).evaluate((heading) => {
    for (let el = heading.parentElement; el; el = el.parentElement) el.scrollTop = 0;
  });
}

async function showActivity(page: Page): Promise<void> {
  await expect(page.getByText("Received aUSD")).toBeVisible();
  await expect(page.getByText("Sent ARCH")).toBeVisible();
}

const SHOTS: StoreShot[] = [
  {
    file: "screenshot-home-light.png",
    theme: "light",
    route: "/dashboard",
    copy: {
      headline: "Your Arch Prime",
      accent: "wallet",
      body: "Bitcoin, ARCH and APL tokens together in one browser extension.",
    },
    prepare: showHome,
  },
  {
    file: "screenshot-home-dark.png",
    theme: "dark",
    route: "/dashboard",
    copy: {
      headline: "Every asset, in",
      accent: "light or dark",
      body: "Follow your system theme, or choose one in Settings.",
    },
    prepare: showAssets,
  },
  {
    file: "screenshot-send-light.png",
    theme: "light",
    route: "/send",
    // Tall enough for the whole review card and its button.
    height: 690,
    copy: {
      headline: "Review before",
      accent: "you send",
      body: "Check the full recipient address, the amount and the network first.",
    },
    prepare: showSendReview,
  },
  {
    file: "screenshot-activity-dark.png",
    theme: "dark",
    route: "/history",
    copy: {
      headline: "Bitcoin and Arch",
      accent: "in one history",
      body: "Follow every transfer, and open any of them in a block explorer.",
    },
    prepare: showActivity,
  },
];

async function installStoreFixtures(context: BrowserContext): Promise<void> {
  await context.route("https://screenshots.arch.network/**", async (route) => {
    const request = route.request();
    const { status, body } = storeResponse(new URL(request.url()).pathname, request.postDataJSON()?.method);
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await context.route("https://api.coingecko.com/**", async (route) => {
    const { status, body } = coingeckoResponse();
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
}

async function capturePopup(page: Page, baseUrl: string, shot: StoreShot, seed: StorageSeed): Promise<Buffer> {
  await page.setViewportSize({ width: 400, height: shot.height ?? 600 });
  await primePage(page, baseUrl, shot.theme, seed);
  // A fresh document, so the app's redirect from "/" can't race the route.
  await page.goto("about:blank");
  await page.goto(`${baseUrl}#${shot.route}`);
  await shot.prepare(page);
  // Let icons, fonts and row entry motion finish.
  await page.waitForTimeout(1_500);
  await page.mouse.move(0, 0);
  return page.screenshot();
}

test("capture Chrome Web Store screenshots", async () => {
  test.skip(!existsSync(EXTENSION_DIR), `Run "npm run build" first: ${EXTENSION_DIR}`);
  const seed = await makeDeterministicWalletSeed([STORE_ACCOUNT], STORE_ACCOUNT.id, {}, "mainnet");

  const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), "arch-wallet-store-")), {
    headless: true,
    channel: "chromium",
    deviceScaleFactor: 2,
    locale: "en-US",
    timezoneId: "UTC",
    // Entry motion can leave rows a pixel apart between runs.
    reducedMotion: "reduce",
    args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
  });
  try {
    await installStoreFixtures(context);
    const baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    const popupPage = await context.newPage();
    const tilePage = await context.newPage();

    for (const shot of SHOTS) {
      await popupPage.bringToFront();
      const popup = await capturePopup(popupPage, baseUrl, shot, seed);
      await tilePage.bringToFront();
      writeFileSync(path.join(STORE_DIR, shot.file), await renderTile(tilePage, popup, shot.theme, shot.copy));
    }
  } finally {
    await context.close();
  }
});
