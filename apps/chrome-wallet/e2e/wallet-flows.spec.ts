import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";

import { BRIDGE_ORPHANED_ERROR, BRIDGE_REPLACED_ERROR } from "../src/provider/bridge-errors";
import { callVault, EXTENSION_DIR,
  PASSWORD,
  extensionId,
  launchExtension,
  openDapp,
  writeKeystore } from "./harness";

const ACCOUNT = {
  id: "e2e-account",
  label: "E2E test wallet",
  btcAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  publicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  archAddress: "11111111111111111111111111111111",
  kind: "turnkey",
  turnkeyResourceId: "e2e-resource",
  organizationId: "e2e-org",
  authMethod: "email",
  createdAt: 0,
};

type SeedOptions = {
  unlocked?: boolean;
  checkpoint?: boolean;
  authMethod?: "email" | "passkey";
};

/**
 * The extension's own management page, which may reload or disable it. Developer mode is switched on
 * first: without it Chrome disables an unpacked extension the moment it reloads.
 */
async function openExtensionsPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto("chrome://extensions");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        (chrome as any).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, resolve),
      ),
  );
  return page;
}

/** What an update does to an open tab: the service worker restarts and the tab's content script is orphaned. */
async function reloadExtension(context: BrowserContext): Promise<void> {
  const id = await extensionId(context);
  const extensions = await openExtensionsPage(context);
  const restarted = context.waitForEvent("serviceworker");
  await extensions.evaluate(
    (id) =>
      new Promise<void>((resolve) => (chrome as any).developerPrivate.reload(id, { failQuietly: true }, resolve)),
    id,
  );
  await restarted;
}

async function disableExtension(context: BrowserContext): Promise<void> {
  const id = await extensionId(context);
  const extensions = await openExtensionsPage(context);
  await extensions.evaluate((id) => (chrome as any).management.setEnabled(id, false), id);
}

function accountOrError(dapp: Page): Promise<unknown> {
  return dapp.evaluate(() => (window as any).arch.getAccount().catch((error: Error) => error.message));
}

async function seedWallet(page: Page, options: SeedOptions = {}): Promise<void> {
  const state = {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network: "testnet4",
    activeAccountId: ACCOUNT.id,
    accounts: [{ ...ACCOUNT, authMethod: options.authMethod ?? ACCOUNT.authMethod }],
    connectedSites: {},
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

  await writeKeystore(page, state, options.unlocked ?? true);
  if (options.checkpoint) {
    await page.evaluate(() =>
      chrome.storage.session.set({
        arch_wallet_recovery_session: {
          step: "otp",
          email: "test@example.com",
          challengeId: "e2e-challenge",
          candidates: [],
          emailMasked: "t***@example.com",
          pickedToken: null,
          pinnedExternalUserId: null,
          pinnedResourceId: null,
          savedAt: Date.now(),
        },
      }),
    );
  }
}

/** What kind of browser window an extension page is in: "popup" or "normal". */
async function windowType(page: Page): Promise<string | undefined> {
  await page.waitForURL(/popup\.html/);
  return page.evaluate(async () => (await chrome.windows.getCurrent()).type);
}

const PASSKEY_PAGE_URL = "https://wallet.arch.network/passkey.html";

/** The ceremony page is injected by the extension; the hosted file is empty. */
async function stubPasskeyPage(context: BrowserContext): Promise<void> {
  await context.route(PASSKEY_PAGE_URL, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Arch Wallet</title>" }),
  );
}

/**
 * Give the passkey page a passkey that answers on its own, as a second
 * Arch Wallet passkey saved on the same device would.
 */
async function addPasskey(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  await cdp.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: {
      credentialId: Buffer.from("e2e-other-wallet-passkey").toString("base64"),
      isResidentCredential: true,
      rpId: "wallet.arch.network",
      privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
      userHandle: Buffer.from("e2e-other-wallet").toString("base64"),
      signCount: 0,
    },
  });
}

/**
 * Load the seeded wallet, unlocked, on the dashboard.
 *
 * Loaded at #/dashboard rather than the bare popup URL. From "/" the app
 * redirects to the dashboard and saves that as the last route; its
 * route restore then reads the saved route and navigates to it a moment
 * later, pulling a test that has already moved on back to the dashboard.
 * Starting on the route it would restore leaves it nothing to do.
 */
async function openUnlockedWallet(page: Page, baseUrl: string): Promise<void> {
  await page.goto(`${baseUrl}#/dashboard`);
  await seedWallet(page);
  await page.reload();
  await expect(page.locator(".app-container")).toBeVisible();
}

/**
 * Open Send and wait until it has rendered. The hash change returns
 * before React routes, and the dashboard still on screen has its own
 * "Get test ARCH" and "Bitcoin" buttons for an asset click to land on.
 */
async function openSend(page: Page, baseUrl: string): Promise<void> {
  await page.goto(`${baseUrl}#/send`);
  await expect(page.getByRole("heading", { name: "Send", exact: true })).toBeVisible();
}

async function installIndexerFixtures(context: BrowserContext): Promise<void> {
  await context.route("https://e2e.arch.network/**", async (route) => {
    const url = new URL(route.request().url());
    const pathName = url.pathname;
    const json = (body: unknown) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });

    if (pathName.endsWith("/fee-estimates")) return json({ "1": 2, "3": 5, "6": 8 });
    if (pathName.endsWith("/utxo")) {
      return json([
        {
          txid: "11".repeat(32),
          vout: 0,
          value: 100_000,
          status: { confirmed: true },
        },
      ]);
    }
    if (pathName.includes("/btc/address/")) {
      return json({ chain_stats: { funded_txo_sum: 100_000, spent_txo_sum: 0 }, spendable_value: 100_000, protected_value: 0 });
    }
    if (pathName.endsWith("/tokens")) return json({ tokens: [] });
    if (pathName.includes("/transactions")) return json({ transactions: [] });
    if (pathName.includes("/accounts/")) {
      return json({ address: ACCOUNT.archAddress, lamports_balance: 0, transaction_count: 0 });
    }
    return json({});
  });
}

test.describe("Chrome wallet functional flows", () => {
  // Never skipped in CI: a missing build there has to fail, not pass quietly.
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;

  test.beforeEach(async () => {
    context = await launchExtension();
    await installIndexerFixtures(context);
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  test("renders onboarding, validates unlock, and resumes recovery", async () => {
    await popup.goto(baseUrl);
    await expect(popup.getByText(/welcome/i).first()).toBeVisible();

    await seedWallet(popup, { unlocked: false });
    await popup.reload();
    await expect(popup.getByText(/unlock/i).first()).toBeVisible();
    await popup.getByPlaceholder("Your password").fill("wrong-password");
    await popup.getByRole("button", { name: /unlock/i }).click();
    await expect(popup.getByText(/that password didn't match/i)).toBeVisible();

    await seedWallet(popup, { checkpoint: true });
    await popup.reload();
    await expect(popup).toHaveURL(/#\/recover/);
  });

  test("an error banner copies a report of the error to the clipboard", async () => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await popup.goto(baseUrl);
    await seedWallet(popup, { unlocked: false });
    await popup.reload();
    await popup.getByPlaceholder("Your password").fill("wrong-password");
    await popup.getByRole("button", { name: /unlock/i }).click();
    await expect(popup.getByRole("alert")).toHaveText(/that password didn't match/i);

    await popup.getByRole("button", { name: "Copy error details" }).click();
    await expect(popup.getByRole("button", { name: "Copied" })).toBeVisible();

    const report = await popup.evaluate(() => navigator.clipboard.readText());
    expect(report).toMatch(/^Error: .*that password didn't match/im);
    expect(report).toMatch(/^Version: \d+\.\d+\.\d+$/m);
    expect(report).toMatch(/^Page: popup\.html/m);
    expect(report).toMatch(/^Wallet: locked$/m);
    // Nothing about the wallet behind the lock screen.
    expect(report).not.toContain(ACCOUNT.btcAddress);
  });

  test("Send report posts the report to the Hub only once confirmed, and shows its reference", async () => {
    const failedRequestId = "e2e0fa11-0000-4000-8000-000000000001";
    const reportId = "e2e0cafe-0000-4000-8000-000000000002";
    // The Hub answers 502 whenever the indexer behind it fails.
    await context.route("https://e2e.arch.network/v1/indexer/**", (route) =>
      route.fulfill({
        status: 502,
        contentType: "application/json",
        headers: { "x-request-id": failedRequestId },
        body: JSON.stringify({
          statusCode: 502,
          error: "BadGateway",
          message: "Indexer error 500 Internal Server Error (https://indexer.invalid/v1): upstream exploded",
        }),
      }),
    );
    const posted: Array<{ method: string; headers: Record<string, string>; body: string | null }> = [];
    await context.route("https://e2e.arch.network/v1/error-reports", (route) => {
      const request = route.request();
      posted.push({ method: request.method(), headers: request.headers(), body: request.postData() });
      return route.fulfill({
        status: 202,
        contentType: "application/json",
        headers: { "x-request-id": reportId },
        body: JSON.stringify({ id: reportId }),
      });
    });
    // An error in the service worker, for the report to carry.
    await context.serviceWorkers()[0].evaluate(() => {
      setTimeout(() => {
        throw new Error("e2e background failure");
      }, 0);
    });

    await openUnlockedWallet(popup, baseUrl);
    const banner = popup.locator(".error-banner").first();
    await expect(banner.getByRole("alert")).toHaveText(/couldn't load your balances/i, { timeout: 20_000 });
    // The id of the failed request, short on screen and whole in the report.
    await expect(banner.locator(".error-banner-ref")).toHaveText("Ref e2e0fa11");

    await banner.getByRole("button", { name: "Send report" }).click();
    await expect(banner.getByText(/to the Wallet Hub at e2e\.arch\.network, where its operators can read it/)).toBeVisible();
    expect(posted).toEqual([]);

    await banner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(banner.getByRole("status")).toHaveText("Report sent. Reference e2e0cafe");

    expect(posted).toHaveLength(1);
    expect(posted[0].method).toBe("POST");
    expect(posted[0].headers["x-api-key"]).toBe("e2e-key");
    expect(posted[0].headers["authorization"]).toBeUndefined();
    const body = JSON.parse(posted[0].body!);
    expect(Object.keys(body)).toEqual(["report"]);
    const report: string = body.report;
    expect(report).toMatch(/^Error: Couldn't load your balances/m);
    expect(report).toMatch(new RegExp(`^Hub request: ${failedRequestId}$`, "m"));
    expect(report).toMatch(/^Version: \d+\.\d+\.\d+$/m);
    expect(report).toMatch(/^Page: popup\.html#\/dashboard$/m);
    expect(report).toMatch(/^Wallet: testnet4, /m);
    expect(report).toMatch(/ popup WARN Hub request failed /);
    expect(report).toMatch(/ background ERROR uncaught error .*e2e background failure/);
    // Nothing that says whose wallet it is.
    for (const secret of [ACCOUNT.btcAddress, ACCOUNT.archAddress, ACCOUNT.publicKeyHex, ACCOUNT.id, ACCOUNT.label]) {
      expect(report).not.toContain(secret);
    }
  });

  test("a passkey wait says where to finish and can be cancelled", async () => {
    await stubPasskeyPage(context);
    await popup.goto(baseUrl);
    await seedWallet(popup, { unlocked: false, authMethod: "passkey" });
    await popup.reload();

    const passkeyOpened = context.waitForEvent("page");
    await popup.getByPlaceholder("Your password").fill(PASSWORD);
    await popup.getByRole("button", { name: /unlock/i }).click();

    const passkeyPage = await passkeyOpened;
    await expect(passkeyPage.getByRole("button", { name: "My passkey isn't listed" })).toBeVisible();
    await expect(popup.getByText("Waiting for your passkey")).toBeVisible();

    await popup.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => passkeyPage.isClosed()).toBe(true);
    await expect(popup.getByText("Waiting for your passkey")).toBeHidden();
    await expect(popup.locator(".app-container")).toBeVisible();
  });

  test("a wrong passkey at unlock is reported and can be retried", async () => {
    await stubPasskeyPage(context);
    // Turnkey's reply when the passkey that answered is not on the wallet's sub-org.
    await context.route("https://api.turnkey.com/**", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          code: 16,
          message:
            "credential ID could not be found in organization or its parent organization organizationId=e2e-org credentialId=e2e",
          details: [{ turnkeyErrorCode: "CREDENTIAL_NOT_FOUND" }],
        }),
      }),
    );
    await popup.goto(baseUrl);
    await seedWallet(popup, { unlocked: false, authMethod: "passkey" });
    await popup.reload();

    const passkeyOpened = context.waitForEvent("page");
    await popup.getByPlaceholder("Your password").fill(PASSWORD);
    await popup.getByRole("button", { name: /unlock/i }).click();
    const passkeyPage = await passkeyOpened;
    await addPasskey(context, passkeyPage);
    await passkeyPage.getByRole("button", { name: "Continue" }).click();

    await expect(popup.getByText("Signing is not unlocked yet")).toBeVisible();
    await expect(popup.getByText(`That passkey isn't registered to "${ACCOUNT.label}"`)).toBeVisible();
    await expect(popup.locator(".app-container")).toBeVisible();

    const retryOpened = context.waitForEvent("page");
    await popup.getByRole("button", { name: "Try again" }).click();
    const retryPage = await retryOpened;
    await expect(popup.getByText("Waiting for your passkey")).toBeVisible();
    await expect(popup.getByText("Signing is not unlocked yet")).toBeHidden();

    await popup.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => retryPage.isClosed()).toBe(true);
    await expect(popup.getByText("Signing is not unlocked yet")).toBeHidden();
  });

  test("prepares a Bitcoin send entirely from deterministic indexer fixtures", async () => {
    await openUnlockedWallet(popup, baseUrl);
    await openSend(popup, baseUrl);

    await popup.locator(".send-asset-card", { hasText: "Bitcoin" }).click();
    await popup.getByPlaceholder("tb1p…").fill(ACCOUNT.btcAddress);
    await popup.getByPlaceholder("0.00").fill("0.0005");
    await popup.getByRole("button", { name: "Review" }).click();

    await expect(popup.getByRole("heading", { name: "Review" })).toBeVisible();
    await expect(popup.getByText(/network fee/i)).toBeVisible();
    await expect(popup.locator(".review-section-row", { hasText: "Fee" })).toContainText("0.00001232 BTC");

    // Closing the popup on the review comes back to it, reviewed afresh.
    await popup.goto("about:blank");
    await popup.goto(`${baseUrl}#/send`);
    await expect(popup.getByRole("heading", { name: "Review" })).toBeVisible();
    await expect(popup.locator(".review-hero-amount")).toHaveText("0.0005 BTC");
    await popup.getByRole("button", { name: "Back" }).click();
    await popup.goto("about:blank");
    await popup.goto(`${baseUrl}#/send`);
    await expect(popup.getByPlaceholder("0.00")).toHaveValue("0.0005");
  });

  test("blocks ARCH send review when a .arch name cannot be resolved", async () => {
    await openUnlockedWallet(popup, baseUrl);
    await openSend(popup, baseUrl);

    await popup.locator(".send-asset-card", { hasText: "Arch" }).click();
    await popup.getByPlaceholder("Arch address or .arch name").fill("nobody-e2e.arch");
    await popup.getByPlaceholder("0.00").fill("0.001");
    await expect(popup.getByText(/Unresolved name or invalid Arch address/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(popup.getByRole("button", { name: "Review" })).toBeDisabled();
  });

  test("accepts a literal Arch address for send without name resolution", async () => {
    await openUnlockedWallet(popup, baseUrl);
    await openSend(popup, baseUrl);

    await popup.locator(".send-asset-card", { hasText: "Arch" }).click();
    await popup.getByPlaceholder("Arch address or .arch name").fill(ACCOUNT.archAddress);
    await popup.getByPlaceholder("0.00").fill("0.001");
    await popup.getByRole("button", { name: "Review", exact: true }).click();
    await expect(popup.locator(".review-card .transfer-address")).toHaveText(ACCOUNT.archAddress);
  });

  test("dapp connect approval persists consent and rejection returns an error", async () => {
    await popup.goto(baseUrl);
    await seedWallet(popup);

    const dapp = await openDapp(context, "toolbar");

    const toolbarText = () => popup.evaluate(() =>
      chrome.extension.getViews({ type: "popup" })[0]?.document.body?.innerText ?? "",
    );
    const windowCount = () => popup.evaluate(async () => (await chrome.windows.getAll()).length);
    const clickAction = async (selector: string) => {
      await expect.poll(() => popup.evaluate((selector) => {
        const view = chrome.extension.getViews({ type: "popup" })[0];
        const button = view?.document.querySelector<HTMLButtonElement>(selector);
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }, selector)).toBe(true);
    };
    const before = await windowCount();
    await dapp.evaluate(() => {
      (window as any).__connect = (window as any).arch.connect();
    });
    await expect.poll(toolbarText).toMatch(/wants to connect/i);
    expect(await toolbarText()).toContain("e2e-dapp.test");
    expect(await windowCount()).toBe(before);
    await clickAction(".approve-footer .btn-primary");
    await expect.poll(() => dapp.evaluate(() => (window as any).__connect)).toEqual({
      address: ACCOUNT.btcAddress,
      publicKey: ACCOUNT.publicKeyHex,
      archAddress: ACCOUNT.archAddress,
      kind: ACCOUNT.kind,
      network: "testnet4",
    });
    await expect.poll(toolbarText).toBe("");

    // With a session to sign with, no email code is needed.
    await popup.evaluate((accountId) => chrome.storage.session.set({
      "arch-wallet:session-snapshot": { accountId, expiresAt: Date.now() + 3_600_000, publicKeyHex: "02" },
    }), ACCOUNT.id);
    await dapp.evaluate(() => {
      (window as any).__sign = (window as any).arch.signMessage(new Uint8Array([1, 2, 3])).catch(
        (error: Error) => error.message,
      );
    });
    await expect.poll(toolbarText).toMatch(/sign message/i);
    expect(await windowCount()).toBe(before);
    await clickAction(".approve-footer .btn-secondary");
    await expect.poll(() => dapp.evaluate(() => (window as any).__sign)).toMatch(/user rejected/i);
    await expect.poll(toolbarText).toBe("");

    // Closing Chrome's toolbar action must also release the dapp request.
    await dapp.evaluate(() => {
      (window as any).__dismiss = (window as any).arch.signMessage(new Uint8Array([4])).catch(
        (error: Error) => error.message,
      );
    });
    await expect.poll(toolbarText).toMatch(/sign message/i);
    await popup.evaluate(() => chrome.extension.getViews({ type: "popup" })[0].close());
    await expect.poll(() => dapp.evaluate(() => (window as any).__dismiss)).toMatch(/user rejected/i);
  });

  test("signing that can send the user elsewhere opens in a small window, and waits there", async () => {
    await popup.goto(baseUrl);
    await seedWallet(popup, { authMethod: "email" });
    const dapp = await openDapp(context, "toolbar");
    const pending = (name: string) => dapp.evaluate((name) => (window as any)[name], name);

    await dapp.evaluate(() => void ((window as any).__connect = (window as any).arch.connect()));
    await expect.poll(() => popup.evaluate(() => {
      const button = chrome.extension.getViews({ type: "popup" })[0]
        ?.document.querySelector<HTMLButtonElement>(".approve-footer .btn-primary");
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })).toBe(true);
    await pending("__connect");

    // An email wallet may need a code from the inbox.
    let opened = context.waitForEvent("page");
    await dapp.evaluate(() => {
      (window as any).__sign = (window as any).arch.signMessage(new Uint8Array([1, 2, 3])).catch((e: Error) => e.message);
    });
    const approval = await opened;
    await expect(approval.getByText("Sign message").first()).toBeVisible();
    expect(await windowType(approval)).toBe("popup");
    await popup.bringToFront();
    await dapp.bringToFront();

    // The toolbar icon counts it, and the wallet leads back to it.
    const badge = () => popup.evaluate(() => chrome.action.getBadgeText({}));
    await expect.poll(badge).toBe("1");
    await popup.locator(".pending-approval").click();
    await expect.poll(() => approval.evaluate(() => document.visibilityState)).toBe("visible");
    await approval.getByRole("button", { name: "Reject" }).click();
    expect(await pending("__sign")).toMatch(/user rejected/i);
    await expect.poll(badge).toBe("");
    await expect(popup.locator(".pending-approval")).toBeHidden();

    // So may signing with a wallet that is still locked.
    expect(await callVault(popup, "lock")).toMatchObject({ ok: true });
    opened = context.waitForEvent("page");
    await dapp.evaluate(() => {
      (window as any).__locked = (window as any).arch.signMessage(new Uint8Array([5])).catch((e: Error) => e.message);
    });
    const unlock = await opened;
    await expect(unlock.getByRole("button", { name: "Unlock" })).toBeVisible();
    await dapp.bringToFront();
    await expect(unlock.getByRole("button", { name: "Unlock" })).toBeVisible();
  });

  test("connecting a locked passkey wallet stays in the toolbar and asks for no passkey", async () => {
    await popup.goto(baseUrl);
    await seedWallet(popup, { unlocked: false, authMethod: "passkey" });
    const dapp = await openDapp(context, "toolbar");
    const pages = context.pages().length;

    await dapp.evaluate(() => void ((window as any).__connect = (window as any).arch.connect()));
    const inToolbar = (step: "unlock" | "approve") => expect.poll(() => popup.evaluate(({ step, password }) => {
      const view = chrome.extension.getViews({ type: "popup" })[0] as (Window & typeof globalThis) | undefined;
      if (step === "unlock") {
        const input = view?.document.querySelector<HTMLInputElement>('input[placeholder="Your password"]');
        if (!view || !input) return false;
        Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")!.set!.call(input, password);
        input.dispatchEvent(new view.Event("input", { bubbles: true }));
      }
      const button = step === "approve"
        ? view?.document.querySelector<HTMLButtonElement>(".approve-footer .btn-primary")
        : [...view!.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Unlock");
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, { step, password: PASSWORD })).toBe(true);
    await inToolbar("unlock");
    await inToolbar("approve");

    expect(await dapp.evaluate(() => (window as any).__connect)).toMatchObject({ address: ACCOUNT.btcAddress });
    expect(context.pages().length).toBe(pages);
  });

  test("a passkey opens in a small window to sign, and not at all to connect", async () => {
    await stubPasskeyPage(context);
    await popup.goto(baseUrl);
    await seedWallet(popup, { unlocked: false, authMethod: "passkey" });
    // The side panel can't be opened for a site, so its approvals use the window.
    const dapp = await openDapp(context);

    let opened = context.waitForEvent("page");
    await dapp.evaluate(() => void ((window as any).__connect = (window as any).arch.connect()));
    const connect = await opened;
    expect(await windowType(connect)).toBe("popup");
    const pages = context.pages().length;
    await connect.getByPlaceholder("Your password").fill(PASSWORD);
    await connect.getByRole("button", { name: "Unlock" }).click();
    await expect(connect.getByText(/wants to connect/i)).toBeVisible();
    await connect.waitForTimeout(500);
    expect(context.pages().length).toBe(pages);
    await connect.getByRole("button", { name: "Approve" }).click();
    expect(await dapp.evaluate(() => (window as any).__connect)).toMatchObject({ address: ACCOUNT.btcAddress });

    opened = context.waitForEvent("page");
    await dapp.evaluate(() => {
      (window as any).__sign = (window as any).arch.signMessage("hello").catch((e: Error) => e.message);
    });
    const sign = await opened;
    opened = context.waitForEvent("page");
    await sign.getByRole("checkbox").check();
    await sign.getByRole("button", { name: "Sign anyway" }).click();
    const passkey = await opened;
    await expect(passkey.getByRole("button", { name: "Continue" })).toBeVisible();
    const passkeyWindow = await popup.evaluate(async () =>
      (await chrome.windows.getAll({ populate: true })).find((w) => w.tabs?.some((t) => t.url?.includes("passkey.html")))?.type,
    );
    expect(passkeyWindow).toBe("popup");
    await passkey.close();
  });

  test("a page open across an extension update keeps its wallet bridge", async () => {
    await popup.goto(baseUrl);
    await seedWallet(popup);
    const dapp = await openDapp(context);

    const approvalOpened = context.waitForEvent("page");
    await dapp.evaluate(() => {
      (window as any).__connect = (window as any).arch.connect().catch((error: Error) => error.message);
    });
    // Wait for the request to be on screen: Chrome can skip the reloaded worker's
    // onInstalled when the extension reloads while a window of its own is opening.
    await expect((await approvalOpened).getByText(/wants to connect/i)).toBeVisible();

    await reloadExtension(context);

    // The approval window went with the old service worker.
    await expect.poll(() => dapp.evaluate(() => (window as any).__connect)).toBe(BRIDGE_REPLACED_ERROR);
    // The restarted service worker holds no session key, so "Wallet locked"
    // is its own answer: the request crossed a bridge without a page reload.
    await expect.poll(() => accountOrError(dapp)).toBe("Wallet locked");
  });

  test("a page whose extension was turned off is told to reload", async () => {
    await popup.goto(baseUrl);
    await seedWallet(popup);
    const dapp = await openDapp(context);

    await disableExtension(context);

    await expect.poll(() => accountOrError(dapp)).toBe(BRIDGE_ORPHANED_ERROR);
  });
});
