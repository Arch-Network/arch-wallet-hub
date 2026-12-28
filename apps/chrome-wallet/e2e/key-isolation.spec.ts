/**
 * The encryption key and recovery phrases never leave the service worker,
 * checked in the built extension while a recovery-phrase wallet is used.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { pbkdf2Sync } from "node:crypto";

import { FakeHub, HUB_URL } from "./fake-hub";
import {
  EXTENSION_DIR,
  PASSWORD,
  callVault,
  extensionId,
  launchExtension,
  openDapp,
  stopServiceWorker,
  writeKeystore,
} from "./harness";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
/** `PHRASE` at m/86'/1'/0'/0/0, as version 0.10.3 stored it. */
const ACCOUNT = {
  id: "seed-account",
  label: "Seed Wallet",
  btcAddress: "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj",
  publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
  archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 0,
};
const LEGACY_MAINNET_ADDRESS = "bc1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqgga2ca";
const RECIPIENT = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const DAPP = "https://e2e-dapp.test";

const STATE = {
  schemaVersion: 5,
  initialized: true,
  locked: false,
  network: "testnet4",
  activeAccountId: ACCOUNT.id,
  accounts: [ACCOUNT],
  localSeeds: { [ACCOUNT.id]: PHRASE },
  connectedSites: { [DAPP]: { origin: DAPP, connectedAt: 0, accountId: ACCOUNT.id } },
  hubBaseUrl: HUB_URL,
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

test.describe("The key and recovery phrases stay in the service worker", () => {
  // Never skipped in CI: a missing build there has to fail, not pass quietly.
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;
  let hub: FakeHub;
  /** Every answer a wallet page got from the service worker, as JSON. */
  let answers: string[];

  test.beforeEach(async () => {
    context = await launchExtension();
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    hub = new FakeHub({ [ACCOUNT.archAddress]: 5_000_000_000, [LEGACY_MAINNET_ADDRESS]: 100_000 });
    await hub.install(context);
    answers = [];
    await context.exposeFunction("__recordAnswer", (json: string) => void answers.push(json));
    await context.addInitScript(() => {
      const runtime = (globalThis as any).chrome?.runtime;
      if (location.protocol !== "chrome-extension:" || !runtime?.sendMessage) return;
      const send = runtime.sendMessage.bind(runtime);
      runtime.sendMessage = async (...args: unknown[]) => {
        const answer = await send(...args);
        await (window as any).__recordAnswer(JSON.stringify(answer) ?? "");
        return answer;
      };
    });
    popup = await context.newPage();
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, STATE, false);
    await popup.reload();
  });

  test.afterEach(async () => {
    await context.close();
  });

  const unlock = async (page: Page) => {
    await page.locator("#unlock-password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
  };
  const unlockPopup = async () => {
    await unlock(popup);
    await expect(popup.locator(".app-container")).toBeVisible();
  };
  const allSessionStorage = () => popup.evaluate(() => chrome.storage.session.get(null));
  /** Less the dapp events' record of what each connected site may see, which outlives a lock. */
  const sessionStorage = async () => {
    const { arch_wallet_provider_view: _view, ...rest } = await allSessionStorage();
    return rest;
  };

  /** The encryption key, derived here from the password, in the forms it could be stored in. */
  async function encodedKeys(): Promise<string[]> {
    const { salt, iterations } = await popup.evaluate(
      async () => (await chrome.storage.local.get("arch_wallet_keystore")).arch_wallet_keystore as any,
    );
    const key = pbkdf2Sync(PASSWORD, Buffer.from(salt, "base64"), iterations, 32, "sha256");
    return [key.toString("base64"), key.toString("base64url"), key.toString("hex"), [...key].join(",")];
  }

  async function expectNothingLeaked(): Promise<void> {
    const local = await popup.evaluate(() => chrome.storage.local.get(null));
    const seen = JSON.stringify({ session: await allSessionStorage(), local }) + answers.join("\n");
    for (const secret of [...(await encodedKeys()), "abandon", "localSeeds"]) expect(seen).not.toContain(secret);
  }

  async function requestTransfer(dapp: Page): Promise<Page> {
    const opened = context.waitForEvent("page");
    await dapp.evaluate((to) => {
      (window as any).__result = "pending";
      (window as any).arch.sendTransfer({ to, lamports: "1000" }).then(
        (value: unknown) => ((window as any).__result = value),
        (error: Error) => ((window as any).__result = error.message),
      );
    }, RECIPIENT);
    return opened;
  }
  const result = (dapp: Page) => dapp.evaluate(() => (window as any).__result);

  test("unlocking, signing in to the Hub, signing, revealing the phrase and locking", async () => {
    expect(await sessionStorage()).toEqual({});
    await unlockPopup();
    expect(await sessionStorage()).toMatchObject({ arch_wallet_unlocked: true });
    expect(await sessionStorage()).not.toHaveProperty("arch_wallet_session_key");

    // A dapp's transfer: signs a Hub challenge, then the transaction.
    const dapp = await openDapp(context);
    const approval = await requestTransfer(dapp);
    await approval.getByRole("button", { name: "Approve" }).click();
    await expect.poll(() => result(dapp)).toMatchObject({ txid: "cd".repeat(32) });
    expect(hub.transfers).toMatchObject([{ from: ACCOUNT.archAddress, to: RECIPIENT, lamports: "1000" }]);
    expect(hub.linked.size).toBe(1);

    // A Bitcoin send from the address version 0.10.3 showed on mainnet.
    await popup.bringToFront();
    await popup.locator(".network-pill-button").click();
    await popup.locator(".network-menu-item", { hasText: /mainnet/i }).click();
    await popup.getByRole("button", { name: "Switch", exact: true }).click();
    await popup.getByRole("button", { name: "View previous address" }).click();
    await popup.goto(`${baseUrl}#/send`);
    await popup.locator(".send-asset-card", { hasText: "Bitcoin" }).click();
    await popup.getByPlaceholder(/^(bc|tb)1p…$/).fill(LEGACY_MAINNET_ADDRESS);
    await popup.getByPlaceholder("0.00").fill("0.0005");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.locator("button.btn-primary").last().click();
    await expect.poll(() => hub.broadcasts.length).toBe(1);

    await popup.goto(`${baseUrl}#/settings/security`);
    await popup.getByRole("button", { name: "Show recovery phrase" }).click();
    await popup.locator("#show-phrase-password").fill("wrong-password");
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect(popup.getByText("Incorrect password")).toBeVisible();

    expect(answers.length).toBeGreaterThan(10);
    await expectNothingLeaked();

    await popup.locator("#show-phrase-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect(popup.getByRole("group", { name: "Recovery phrase" })).toContainText("about");
    await popup.getByRole("button", { name: "Hide recovery phrase" }).click();

    await popup.goto(`${baseUrl}#/dashboard`);
    await popup.locator(".header-lock-btn").click();
    await expect(popup.locator("#unlock-password")).toBeVisible();
    expect(await sessionStorage()).toEqual({});
    expect(
      await callVault(popup, "signLocalArchPayload", ACCOUNT.id, ACCOUNT.btcAddress, "ab".repeat(32)),
    ).toMatchObject({ ok: false, error: { name: "KeystoreLockedError" } });
  });

  test("a website can't reach the vault through the content script", async () => {
    await unlockPopup();
    const dapp = await openDapp(context);
    const answer = await dapp.evaluate(
      () =>
        new Promise((resolve) => {
          window.addEventListener("message", ({ data }) => {
            if (data?.direction === "to-page" && data.id === "probe") resolve(data.response);
          });
          window.postMessage(
            {
              channel: "arch-wallet-provider",
              direction: "to-extension",
              payload: { id: "probe", type: "WALLET_VAULT", method: "getState", args: [] },
            },
            location.origin,
          );
        }),
    );
    expect(answer).toEqual({ ok: false, error: { name: "Error", message: "Not authorized" } });
  });

  test("a restarted service worker is locked, and a waiting request survives it", async () => {
    await unlockPopup();
    const dapp = await openDapp(context);
    const approval = await requestTransfer(dapp);
    await expect(approval.getByRole("button", { name: "Approve" })).toBeEnabled();

    const otherHubs: string[] = [];
    approval.on("request", (request) => {
      if (request.url().startsWith("https:") && !request.url().startsWith(HUB_URL)) otherHubs.push(request.url());
    });

    await stopServiceWorker(context, popup);
    // The approval's click wakes the new worker, unless a page's own check got
    // there first and has already put the unlock screen in the button's place.
    await approval.getByRole("button", { name: "Approve" }).click({ timeout: 5_000 }).catch(() => undefined);
    await expect(approval.locator("#unlock-password")).toBeVisible();
    await expect(popup.locator("#unlock-password")).toBeVisible();
    expect(await sessionStorage()).not.toHaveProperty("arch_wallet_unlocked");
    expect(await result(dapp)).toBe("pending");
    expect(hub.transfers).toEqual([]);

    await unlock(approval);
    await approval.getByRole("button", { name: "Approve" }).click();
    await expect.poll(() => result(dapp)).toMatchObject({ txid: "cd".repeat(32) });
    expect(hub.transfers).toHaveLength(1);
    // The first click must not carry on with a locked wallet's default settings.
    expect(otherHubs).toEqual([]);

    // The other window noticed the unlock, and nothing stored was lost.
    await expect(popup.locator(".app-container")).toBeVisible();
    expect(await callVault(popup, "getLocalSeed", ACCOUNT.id, PASSWORD)).toEqual({ ok: true, value: PHRASE });
  });
});
