/**
 * The surfaces a user reads before trusting the wallet: the recovery
 * phrase, the approval's network label and footer, and the passkey page
 * injected into wallet.arch.network.
 */
import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { PENDING_REQUEST_KEY_PREFIX } from "../src/messaging/pending-requests";
import { EXTENSION_DIR, extensionId, launchExtension, writeKeystore } from "./harness";

const APPROVE_ORIGIN = "https://dex.example.com";
const PASSKEY_PAGE_URL = "https://wallet.arch.network/passkey.html";

const PASSKEY_ACCOUNT = {
  id: "passkey-account",
  label: "Passkey Wallet",
  btcAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  publicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  archAddress: "11111111111111111111111111111111",
  kind: "turnkey",
  turnkeyResourceId: "e2e-resource",
  organizationId: "e2e-org",
  authMethod: "passkey",
  createdAt: 0,
};

function walletState(network: "testnet4" | "mainnet") {
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network,
    activeAccountId: PASSKEY_ACCOUNT.id,
    accounts: [PASSKEY_ACCOUNT],
    connectedSites: {
      [APPROVE_ORIGIN]: { origin: APPROVE_ORIGIN, connectedAt: 0, accountId: PASSKEY_ACCOUNT.id },
    },
    hubBaseUrl: "https://e2e.arch.network",
    hubApiKey: "e2e-key",
    indexerBaseUrl: "",
    indexerApiKey: "",
    openAs: "popup",
    recentRecipients: [],
    contacts: [],
    autoLockMinutes: 15,
    sentryOptIn: false,
    debugMode: false,
  };
}

/** Open a blind-sign approval, which needs no indexer or Hub to render. */
async function openApproval(page: Page, baseUrl: string, network: "testnet4" | "mainnet"): Promise<void> {
  await page.goto(baseUrl);
  await writeKeystore(page, walletState(network), true);
  await page.evaluate(
    ({ key, request }) => chrome.storage.session.set({ [key]: request }),
    {
      key: `${PENDING_REQUEST_KEY_PREFIX}blind`,
      request: {
        id: "blind",
        origin: APPROVE_ORIGIN,
        createdAt: Date.now(),
        type: "SIGN_ARCH_MESSAGE_HASH",
        payload: { messageHashHex: "5f".repeat(32) },
      },
    },
  );
  await page.goto("about:blank");
  await page.goto(`${baseUrl}#/approve/blind`);
  await expect(page.getByRole("button", { name: "Sign anyway" })).toBeVisible();
}

/** The passkey page as the wallet opens and fills it, after `Sign anyway`. */
async function startPasskeySigning(context: BrowserContext, approval: Page): Promise<Page> {
  await approval.getByRole("checkbox").check();
  const opened = context.waitForEvent("page");
  await approval.getByRole("button", { name: "Sign anyway" }).click();
  const passkeyPage = await opened;
  await expect(passkeyPage.getByRole("button", { name: "Continue" })).toBeVisible();
  return passkeyPage;
}

function cornerLabel(page: Page): Promise<string> {
  return page.locator(".approve-shell").evaluate((el) => getComputedStyle(el, "::before").content);
}

/** WCAG contrast of an element's text on the nearest opaque background behind it. */
function textContrast(target: Locator): Promise<number> {
  return target.evaluate((el) => {
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
    let node: Element | null = el;
    let background = [255, 255, 255];
    while (node) {
      const [r, g, b, a = 1] = channels(getComputedStyle(node).backgroundColor);
      if (a === 1) {
        background = [r, g, b];
        break;
      }
      node = node.parentElement;
    }
    const [hi, lo] = [luminance(channels(getComputedStyle(el).color).slice(0, 3)), luminance(background)].sort(
      (a, b) => b - a,
    );
    return (hi + 0.05) / (lo + 0.05);
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`Security surfaces (${theme})`, () => {
    test.skip(
      !existsSync(EXTENSION_DIR) && !process.env.CI,
      `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
    );

    let context: BrowserContext;
    let popup: Page;
    let baseUrl: string;

    test.beforeEach(async () => {
      context = await launchExtension(theme);
      await context.route(PASSKEY_PAGE_URL, (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Arch Wallet</title>" }),
      );
      baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
      popup = await context.newPage();
    });

    test.afterEach(async () => {
      await context.close();
    });

    test("recovery words and their numbers meet AA, with no copy control", async () => {
      await popup.goto(baseUrl);
      await popup.locator(".onboarding-choice-card-title", { hasText: "Create a new wallet" }).click();
      await popup.getByText("Recovery phrase (12 words)").click();

      const grid = popup.getByRole("group", { name: "Recovery phrase" });
      await expect(grid.locator(".recovery-word")).toHaveCount(12);
      await expect(grid.locator("button")).toHaveCount(0);
      expect(await textContrast(grid.locator(".recovery-word").first())).toBeGreaterThanOrEqual(7);
      expect(await textContrast(grid.locator(".recovery-word-index").first())).toBeGreaterThanOrEqual(4.5);
    });

    test("approvals name the network, on mainnet as on testnet", async () => {
      await openApproval(popup, baseUrl, "mainnet");
      expect(await cornerLabel(popup)).toBe('"MAINNET"');

      // States without the request details are still a mainnet approval.
      await popup.goto("about:blank");
      await popup.goto(`${baseUrl}#/approve/gone`);
      await expect(popup.getByText("This request is no longer available")).toBeVisible();
      expect(await cornerLabel(popup)).toBe('"MAINNET"');

      await openApproval(popup, baseUrl, "testnet4");
      await expect(popup.locator(".approve-shell")).toHaveAttribute("data-network", "testnet4");
      expect(await popup.locator(".app-container").evaluate((el) => getComputedStyle(el, "::before").content)).toBe(
        '"TESTNET"',
      );
    });

    for (const size of [
      { width: 400, height: 640 },
      { width: 1000, height: 800 },
    ]) {
      test(`the passkey banner leaves the footer clear at ${size.width}x${size.height}`, async () => {
        await popup.setViewportSize(size);
        await openApproval(popup, baseUrl, "mainnet");
        const footer = popup.locator(".approve-footer");
        const before = await footer.boundingBox();

        await startPasskeySigning(context, popup);
        const banner = popup.locator(".passkey-wait");
        await expect(banner).toContainText("Waiting for your passkey");

        const bannerBox = (await banner.boundingBox())!;
        expect(await footer.boundingBox()).toEqual(before);
        expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(before!.y);
        // Nothing sits on top of either button.
        for (const button of await footer.getByRole("button").all()) {
          expect(
            await button.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            }),
          ).toBe(true);
        }

        await banner.getByRole("button", { name: "Cancel" }).click();
        await expect(banner).toBeHidden();
      });
    }

    test("the injected passkey page uses Arch Prime colours at AA", async () => {
      await openApproval(popup, baseUrl, "mainnet");
      const passkeyPage = await startPasskeySigning(context, popup);

      const button = passkeyPage.getByRole("button", { name: "Continue" });
      await expect(button).toHaveCSS("background-color", theme === "light" ? "rgb(22, 22, 26)" : "rgb(243, 242, 238)");
      await expect(passkeyPage.locator("body")).toHaveCSS(
        "background-color",
        theme === "light" ? "rgb(242, 242, 242)" : "rgb(13, 13, 15)",
      );
      await expect(passkeyPage.locator("svg path")).toHaveAttribute("fill", "#ff5e00");
      for (const text of [
        button,
        passkeyPage.getByRole("heading", { name: "Confirm your passkey" }),
        passkeyPage.getByText("Choose iCloud Keychain"),
      ]) {
        expect(await textContrast(text)).toBeGreaterThanOrEqual(4.5);
      }

      // A dismissed prompt is reported in the danger colour.
      await passkeyPage.evaluate(() => {
        navigator.credentials.get = () => Promise.reject(new Error("The operation was not allowed."));
      });
      await button.click();
      const error = passkeyPage.getByText("The passkey prompt was dismissed. Continue to try again.");
      await expect(error).toBeVisible();
      expect(await textContrast(error)).toBeGreaterThanOrEqual(4.5);
    });
  });
}
