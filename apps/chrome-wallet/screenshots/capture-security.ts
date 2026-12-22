/**
 * Review captures of the security surfaces: mainnet approvals, the passkey
 * banner during an approval, the recovery phrase, and the ceremony page the
 * extension injects into wallet.arch.network. One browser per theme, since
 * the injected page reads the browser's colour scheme.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EXTENSION_DIR, extensionId, launchExtension } from "../e2e/harness";
import { APPROVE_BALANCE_LAMPORTS, APPROVE_ORIGIN, approveRoute, withPendingRequest, type ApproveFixtureId } from "./lib/approve";
import { FIXTURE_ACCOUNTS, fixtureResponse, type FixtureAccountId } from "./lib/fixtures";
import { primePage } from "./lib/prime";
import { makeDeterministicWalletSeed, type StorageSeed } from "./lib/seed";

const REVIEW_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".screenshots", "review");
const PASSKEY_PAGE_URL = "https://wallet.arch.network/passkey.html";

const POPUP = { size: "popup", width: 400, height: 640 };
const PANEL_WIDE = { size: "panel-wide", width: 1000, height: 800 };

/** A mainnet wallet with `account` active and connected to the dapp. */
function mainnetSeed(account: FixtureAccountId): Promise<StorageSeed> {
  const id = String(FIXTURE_ACCOUNTS[account].id);
  return makeDeterministicWalletSeed(
    Object.values(FIXTURE_ACCOUNTS),
    id,
    { [APPROVE_ORIGIN]: { origin: APPROVE_ORIGIN, connectedAt: 0, accountId: id } },
    "mainnet",
  );
}

async function installFixtures(context: BrowserContext): Promise<void> {
  await context.route("https://screenshots.arch.network/**", async (route) => {
    const request = route.request();
    const { status, body } = fixtureResponse(
      new URL(request.url()).pathname,
      { btcHistory: "ok", archAccountLamports: APPROVE_BALANCE_LAMPORTS },
      request.postDataJSON()?.method,
    );
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await context.route(`${APPROVE_ORIGIN}/**`, (route) => route.abort());
  await context.route(PASSKEY_PAGE_URL, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Arch Wallet</title>" }),
  );
}

async function openApproval(page: Page, baseUrl: string, theme: "light" | "dark", account: FixtureAccountId, id: ApproveFixtureId): Promise<void> {
  await primePage(page, baseUrl, theme, withPendingRequest(await mainnetSeed(account), id));
  await page.goto("about:blank");
  await page.goto(`${baseUrl}#${approveRoute(id)}`);
  await expect(page.locator(".approve-footer")).toBeVisible();
  // Let the balance checks and fonts land.
  await page.waitForTimeout(1_500);
}

function shot(page: Page, name: string): Promise<Buffer> {
  return page.screenshot({ path: path.join(REVIEW_DIR, `${name}.png`) });
}

for (const theme of ["light", "dark"] as const) {
  test(`capture security surfaces (${theme})`, async () => {
    test.skip(!existsSync(EXTENSION_DIR), `Run "npm run build" first: ${EXTENSION_DIR}`);
    mkdirSync(REVIEW_DIR, { recursive: true });

    const context = await launchExtension(theme);
    try {
      await installFixtures(context);
      const baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
      const page = await context.newPage();

      for (const { size, ...viewport } of [POPUP, PANEL_WIDE]) {
        await page.setViewportSize(viewport);
        for (const id of ["transfer", "token"] as const) {
          await openApproval(page, baseUrl, theme, "native-email", id);
          await shot(page, `approve-mainnet-${id}-${size}-${theme}`);
        }

        await openApproval(page, baseUrl, theme, "native-passkey", "blind-sign");
        await page.getByRole("checkbox").check();
        const opened = context.waitForEvent("page");
        await page.getByRole("button", { name: "Sign anyway" }).click();
        const passkeyPage = await opened;
        await expect(passkeyPage.getByRole("button", { name: "Continue" })).toBeVisible();
        await expect(page.locator(".passkey-wait")).toBeVisible();
        await shot(page, `approve-passkey-banner-${size}-${theme}`);
        if (size === "popup") {
          await passkeyPage.setViewportSize({ width: 440, height: 640 });
          await shot(passkeyPage, `passkey-ceremony-${theme}`);
        }
        await page.locator(".passkey-wait").getByRole("button", { name: "Cancel" }).click();
      }

      await page.setViewportSize(POPUP);
      await primePage(page, baseUrl, theme, undefined);
      await page.goto("about:blank");
      await page.goto(baseUrl);
      await page.locator(".onboarding-choice-card-title", { hasText: "Create a new wallet" }).click();
      await page.getByText("Recovery phrase (12 words)").click();
      const grid = page.getByRole("group", { name: "Recovery phrase" });
      await grid.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await shot(page, `recovery-phrase-popup-${theme}`);
    } finally {
      await context.close();
    }
  });
}
