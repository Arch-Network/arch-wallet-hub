import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

/** "abandon ... about" at m/86'/1'/0'/0/0. */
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
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const RECIPIENT = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const DAPP = "https://e2e-dapp.test";
const MINUTE = 60_000;

function walletState(connected: boolean) {
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network: "testnet4",
    activeAccountId: ACCOUNT.id,
    accounts: [ACCOUNT],
    localSeeds: { [ACCOUNT.id]: PHRASE },
    connectedSites: connected ? { [DAPP]: { origin: DAPP, connectedAt: 0, accountId: ACCOUNT.id } } : {},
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
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

test.describe("Several windows, one wallet", () => {
  // Never skipped in CI: a missing build there has to fail, not pass quietly.
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;
  let hub: FakeHub;

  test.beforeEach(async () => {
    context = await launchExtension();
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    hub = new FakeHub({ [ACCOUNT.archAddress]: 5_000_000_000 });
    await hub.install(context);
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  async function openWallet({ connected }: { connected: boolean }): Promise<void> {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, walletState(connected), true);
    await popup.reload();
    await expect(popup.locator(".app-container")).toBeVisible();
  }

  /** Call the injected provider, and return the approval window it opens. */
  async function request(dapp: Page, method: "connect" | "sendTransfer"): Promise<Page> {
    const opened = context.waitForEvent("page");
    await dapp.evaluate(
      ({ method, to }) => {
        (window as any).__result = "pending";
        (window as any).arch[method]({ to, lamports: "1000" }).then(
          (value: unknown) => ((window as any).__result = value),
          (error: Error) => ((window as any).__result = error.message),
        );
      },
      { method, to: RECIPIENT },
    );
    const approval = await opened;
    await expect(approval.getByRole("button", { name: "Approve" })).toBeEnabled();
    return approval;
  }

  const result = (dapp: Page) => dapp.evaluate(() => (window as any).__result);
  const approve = (page: Page) => page.getByRole("button", { name: "Approve" }).click();
  const keystoreBlob = () =>
    popup.evaluate(async () => (await chrome.storage.local.get("arch_wallet_keystore")).arch_wallet_keystore);

  test("a change in the popup and one in the service worker both survive", async () => {
    await openWallet({ connected: false });
    const dapp = await openDapp(context);
    const approval = await request(dapp, "connect");
    const before = await keystoreBlob();

    // Hold the lock so both writers are waiting at the same time.
    const holder = await context.newPage();
    await holder.goto(baseUrl.replace("popup.html", "sidepanel.html"));
    await holder.evaluate(
      () =>
        new Promise<void>((held) => {
          void navigator.locks.request("arch_wallet_keystore", () => {
            held();
            return new Promise<void>((resolve) => ((window as any).__release = resolve));
          });
        }),
    );
    await popup.bringToFront();
    await popup.locator(".network-pill-button").click();
    await popup.locator(".network-menu-item", { hasText: /mainnet/i }).click();
    await popup.getByRole("button", { name: "Switch", exact: true }).click();
    await approve(approval);
    const waiting = () =>
      popup.evaluate(
        async () => (await navigator.locks.query()).pending!.filter((l) => l.name === "arch_wallet_keystore").length,
      );
    await expect.poll(waiting).toBeGreaterThanOrEqual(2);
    expect(await keystoreBlob()).toEqual(before);

    await holder.evaluate(() => (window as any).__release());
    await expect.poll(() => result(dapp)).toMatchObject({ archAddress: ACCOUNT.archAddress });
    await expect(popup.locator(".network-pill-button")).toHaveText(/mainnet/i);
    // Both are in the one stored state: the site is connected, on mainnet.
    await popup.reload();
    await expect(popup.locator(".network-pill-button")).toHaveText(/mainnet/i);
    await expect.poll(() => dapp.evaluate(() => (window as any).arch.getAccount())).toMatchObject({
      address: expect.stringMatching(/^bc1p/),
    });
  });

  test("a transfer approved twice, in two windows, is sent once", async () => {
    await openWallet({ connected: true });
    const dapp = await openDapp(context);
    const first = await request(dapp, "sendTransfer");
    const second = await context.newPage();
    await second.goto(first.url());
    await expect(second.getByRole("button", { name: "Approve" })).toBeEnabled();

    const reply = deferred();
    hub.submitReply = reply.promise;
    // Two clicks before the page can disable the button, and one elsewhere.
    const doubleClick = () =>
      first.getByRole("button", { name: "Approve" }).evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    await Promise.all([doubleClick(), approve(second)]);

    const refusal = (page: Page) => page.getByText(/already being processed in another wallet window/).count();
    await expect.poll(async () => (await refusal(first)) + (await refusal(second))).toBe(1);
    await expect.poll(() => hub.transfers.length).toBe(1);
    expect(await result(dapp)).toBe("pending");

    // Trying again in the refused window doesn't help while the first is out.
    const refused = (await refusal(first)) ? first : second;
    await approve(refused);
    await expect(refused.getByRole("button", { name: "Approve" })).toBeEnabled();
    // Neither does rejecting: only the window that sent it knows how it ended.
    await refused.evaluate(
      (requestId) => chrome.runtime.sendMessage({ type: "REJECT_REQUEST", requestId }),
      first.url().split("/").pop(),
    );
    expect(await result(dapp)).toBe("pending");

    reply.resolve();
    await expect.poll(() => result(dapp)).toMatchObject({ txid: "cd".repeat(32) });
    expect(hub.transfers).toHaveLength(1);
    expect(hub.created).toHaveLength(1);
  });

  test("closing the window while a transfer is being sent doesn't report it as rejected", async () => {
    await openWallet({ connected: true });
    const dapp = await openDapp(context);
    const approval = await request(dapp, "sendTransfer");
    const reply = deferred();
    hub.submitReply = reply.promise;
    await approve(approval);
    await expect.poll(() => hub.transfers.length).toBe(1);

    await approval.close();
    await expect.poll(() => result(dapp)).toMatch(/^Transfer status unknown: .*may have been sent/);
    reply.resolve();
  });

  test("a dapp waits past two minutes, and an expired request can't be sent", async () => {
    await openWallet({ connected: true });
    const dapp = await openDapp(context);
    await dapp.clock.install();
    let approval = await request(dapp, "sendTransfer");
    await dapp.clock.runFor(4.5 * MINUTE);
    expect(await result(dapp)).toBe("pending");
    await approve(approval);
    await expect.poll(() => result(dapp)).toMatchObject({ txid: "cd".repeat(32) });
    expect(hub.transfers).toHaveLength(1);

    approval = await request(dapp, "sendTransfer");
    await approval.evaluate(
      async ({ requestId, age }) => {
        const key = `arch_wallet_pending_request:${requestId}`;
        const stored = (await chrome.storage.session.get(key))[key] as any;
        await chrome.storage.session.set({ [key]: { ...stored, createdAt: stored.createdAt - age } });
      },
      { requestId: approval.url().split("/").pop(), age: 5 * MINUTE + 1 },
    );
    await approve(approval);
    await expect(approval.getByText("This request is too old to approve.")).toBeVisible();
    expect(hub.created).toHaveLength(1);
    expect(hub.transfers).toHaveLength(1);
  });

  test("Lock takes effect while the session cleanup hangs", async () => {
    await openWallet({ connected: true });
    const dapp = await openDapp(context);
    await popup.evaluate(() => {
      IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest;
      IDBFactory.prototype.deleteDatabase = () => ({}) as IDBOpenDBRequest;
    });

    await popup.locator(".header-lock-btn").click();
    await expect(popup.locator("#unlock-password")).toBeVisible();
    expect(await popup.evaluate(() => chrome.storage.session.get("arch_wallet_session_key"))).toEqual({});
    await expect
      .poll(() => dapp.evaluate(() => (window as any).arch.getAccount().catch((e: Error) => e.message)))
      .toBe("Wallet locked");

    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();
  });
});
