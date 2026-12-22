import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const DAPP_ORIGIN = "https://e2e-dapp.test";
const DAY_MS = 24 * 60 * 60 * 1000;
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
const ARCH_RECIPIENT = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
const HOLDINGS = { [ACCOUNT.btcAddress]: 100_000, [ACCOUNT.archAddress]: 5_250_000_000 };

type SitePermissions = { readState?: boolean; spendingLimitSatsPerDay?: number };

/** An unlocked testnet wallet; `site` connects the E2E dapp with those permissions. */
function walletState(site?: SitePermissions) {
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network: "testnet4",
    activeAccountId: ACCOUNT.id,
    accounts: [ACCOUNT],
    localSeeds: {
      [ACCOUNT.id]: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    },
    connectedSites: site
      ? {
          [DAPP_ORIGIN]: {
            origin: DAPP_ORIGIN,
            connectedAt: 0,
            accountId: ACCOUNT.id,
            permissions: { readState: true, signMessage: false, sendTransfer: false, signPsbt: false, ...site },
          },
        }
      : {},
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

/** Fail matching indexer reads until the returned function is called. */
async function failIndexer(context: BrowserContext, pattern: RegExp, upstreamStatus = 500) {
  const calls: string[] = [];
  let failing = true;
  await context.route(pattern, (route) => {
    calls.push(route.request().url());
    if (!failing) return route.fallback();
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ statusCode: 502, message: `Indexer error ${upstreamStatus} (e2e): failed` }),
    });
  });
  return { calls, recover: () => void (failing = false) };
}

/** Call a provider method; its settled result is read with {@link settled}. */
function call(dapp: Page, method: string, ...args: unknown[]): Promise<void> {
  return dapp.evaluate(
    ({ method, args }) => {
      const w = window as any;
      w.__result = undefined;
      w.arch[method](...args).then(
        (value: unknown) => (w.__result = { value }),
        (error: Error) => (w.__result = { error: error.message }),
      );
    },
    { method, args },
  );
}
const settled = (dapp: Page) => expect.poll(() => dapp.evaluate(() => (window as any).__result));

/** Have the dapp ask for something and return the approval window it opens. */
async function approvalFor(context: BrowserContext, ask: () => Promise<unknown>): Promise<Page> {
  const opened = context.waitForEvent("page");
  await ask();
  const approval = await opened;
  await approval.waitForLoadState("domcontentloaded");
  return approval;
}

test.describe("Failures the wallet must not hide", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;

  const seed = async (site?: SitePermissions) => {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, walletState(site), true);
  };
  const openPage = async (route: string) => {
    await popup.goto(`${baseUrl}#${route}`);
    await popup.reload();
    await expect(popup.locator(".app-container")).toBeVisible();
  };

  test.beforeEach(async () => {
    context = await launchExtension();
    await new FakeHub(HOLDINGS).install(context);
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  test("getBalance answers a connected site through the real provider and bridge", async () => {
    await seed({});
    const dapp = await openDapp(context);
    await call(dapp, "getBalance");
    await settled(dapp).toEqual({ value: { lamports: "5250000000", arch: "5.25" } });
  });

  test("getBalance refuses an unconnected site and one without read access", async () => {
    await seed();
    const dapp = await openDapp(context);
    await call(dapp, "getBalance");
    await settled(dapp).toEqual({ error: "Site not connected" });

    await seed({ readState: false });
    await call(dapp, "getBalance");
    await settled(dapp).toEqual({ error: "This site isn't allowed to read the balance" });
  });

  test("getBalance rejects when the balance can't be read", async () => {
    await seed({});
    await failIndexer(context, /\/indexer\/arch\/accounts\//);
    const dapp = await openDapp(context);
    await call(dapp, "getBalance");
    await settled(dapp).toEqual({ error: "Couldn't load the balance. Check your connection and try again." });
  });

  for (const answer of ["Approve", "Reject"] as const) {
    test(`12 connect() calls at once share one window, and one ${answer} settles them all`, async () => {
      await seed();
      const dapp = await openDapp(context);
      const before = context.pages().length;

      const approval = await approvalFor(context, () =>
        dapp.evaluate(() => {
          const w = window as any;
          w.__connects = Promise.all(
            Array.from({ length: 12 }, () =>
              w.arch.connect().then(
                (account: any) => account.archAddress,
                (error: Error) => error.message,
              ),
            ),
          ).then((all) => (w.__settled = all));
        }),
      );
      await expect(approval.getByText(/wants to connect/i)).toBeVisible();
      // Every call has reached the wallet by now; give a second window time to show up.
      await approval.waitForTimeout(1_000);
      expect(context.pages().length).toBe(before + 1);

      await approval.getByRole("button", { name: answer }).click();
      await expect
        .poll(() => dapp.evaluate(() => (window as any).__settled))
        .toEqual(Array(12).fill(answer === "Approve" ? ACCOUNT.archAddress : expect.stringMatching(/user rejected/i)));
    });
  }

  test("two tabs of one site share the connect window and both get the answer", async () => {
    await seed();
    const first = await openDapp(context);
    const second = await openDapp(context);
    const approval = await approvalFor(context, () => call(first, "connect"));
    await expect(approval.getByText(/wants to connect/i)).toBeVisible();
    const open = context.pages().length;

    await call(second, "connect");
    await approval.waitForTimeout(500);
    expect(context.pages().length).toBe(open);

    await approval.getByRole("button", { name: "Approve" }).click();
    for (const dapp of [first, second]) {
      await settled(dapp).toMatchObject({ value: { archAddress: ACCOUNT.archAddress } });
    }
  });

  test("a connection that can't be saved is reported, not shown as approved", async () => {
    await seed();
    const dapp = await openDapp(context);
    const approval = await approvalFor(context, () => call(dapp, "connect"));
    await expect(approval.getByRole("button", { name: "Approve" })).toBeEnabled();

    await context.serviceWorkers()[0].evaluate(() => {
      chrome.storage.local.set = () => Promise.reject(new Error("e2e disk full"));
    });
    await approval.getByRole("button", { name: "Approve" }).click();

    const alert = approval.getByRole("alert");
    await expect(alert).toContainText("Couldn't connect this site");
    await expect(alert).toContainText("e2e disk full");
    await expect(approval.getByText("Approved", { exact: true })).toHaveCount(0);
    await settled(dapp).toEqual({ error: "e2e disk full" });

    const closed = approval.waitForEvent("close");
    await approval.getByRole("button", { name: "Close" }).click();
    await closed;
  });

  test("Send shows failed balances as unavailable and loads them on Retry", async () => {
    await seed();
    const indexer = await failIndexer(context, /\/indexer\/(btc\/address|arch\/accounts)\//);
    await openPage("/send");

    await expect(popup.locator(".send-asset-balance")).toHaveText(["Unavailable", "Unavailable"]);
    await expect(popup.getByRole("alert")).toContainText("Couldn't load some balances");
    await expect(popup.getByText("No tokens held")).toHaveCount(0);

    indexer.recover();
    await popup.getByRole("button", { name: "Retry" }).click();
    await expect(popup.locator(".send-asset-balance")).toHaveText([/^0\.00100000 BTC$/, /^5\.25\d* ARCH$/]);
    await expect(popup.getByText("No tokens held")).toBeVisible();
    await expect(popup.getByRole("alert")).toHaveCount(0);
  });

  test("Swap shows failed balances as unavailable and loads them on Retry", async () => {
    await seed();
    const indexer = await failIndexer(context, /\/indexer\/arch\/accounts\/[^/]+\/tokens/);
    await openPage("/swap");

    const balances = popup.locator(".swap-card-balance");
    await expect(balances).toHaveText(["Balance unavailable", "Balance unavailable"]);
    await expect(popup.getByText("Couldn't load your token balances", { exact: false })).toBeVisible();

    indexer.recover();
    await popup.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(balances).toHaveText([/^Bal 0/, /^Bal 0/]);
    await expect(popup.getByText("Couldn't load your token balances", { exact: false })).toHaveCount(0);
  });

  test("a damaged spend log blocks a capped site instead of skipping its cap", async () => {
    await seed({ spendingLimitSatsPerDay: 2_000_000_000 });
    const dapp = await openDapp(context);
    const transfer = () => call(dapp, "sendTransfer", { to: ARCH_RECIPIENT, lamports: "1000000" });

    let approval = await approvalFor(context, transfer);
    await expect(approval.getByRole("button", { name: "Approve" })).toBeEnabled();
    await approval.getByRole("button", { name: "Reject" }).click();
    await settled(dapp).toMatchObject({ error: expect.stringMatching(/user rejected/i) });

    await popup.evaluate(() => chrome.storage.local.set({ arch_wallet_spend_log: [{ origin: "damaged" }] }));
    approval = await approvalFor(context, transfer);
    await expect(approval.getByText(/record of recent spending was damaged/)).toBeVisible();
    await expect(approval.getByRole("button", { name: "Approve" })).toBeDisabled();
    await approval.getByRole("button", { name: "Reject" }).click();
    await settled(dapp).toMatchObject({ error: expect.stringMatching(/user rejected/i) });

    // Once a full window has passed, everything the damaged log held has expired.
    await popup.evaluate(
      (dayMs) => chrome.storage.local.set({ arch_wallet_spend_log_incomplete_until: Date.now() - dayMs }),
      DAY_MS,
    );
    approval = await approvalFor(context, transfer);
    await expect(approval.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  test("a transaction hash is signed only after its blind-signing risk is accepted", async () => {
    await seed({});
    const dapp = await openDapp(context);
    const approval = await approvalFor(context, () =>
      dapp.evaluate(() => {
        const w = window as any;
        w.arch.signArchMessageHash(new Uint8Array(32).fill(0xab)).then(
          (value: unknown) => (w.__result = { value }),
          (error: Error) => (w.__result = { error: error.message }),
        );
      }),
    );

    const warning = approval.getByRole("group", { name: "Blind signing warning" });
    await expect(warning).toContainText("the wallet can't read this request");
    await expect(warning).toContainText("Testnet");
    await expect(approval.getByRole("button", { name: "Approve" })).toHaveCount(0);
    const sign = approval.getByRole("button", { name: "Sign anyway" });
    await expect(sign).toBeDisabled();

    await warning.getByRole("checkbox").check();
    await sign.click();
    await settled(dapp).toEqual({ value: { signature64Hex: expect.stringMatching(/^[0-9a-f]{128}$/) } });
  });

  test("a failing indexer route is asked again after its cooldown, without a reload", async () => {
    await seed();
    await popup.clock.install();
    const runes = await failIndexer(context, /\/indexer\/btc\/address\/[^/]+\/runes$/, 400);
    await openPage("/rune/840000:1");
    const retry = popup.getByRole("button", { name: "Retry" }).first();
    await expect(retry).toBeVisible();
    const failedCalls = runes.calls.length;
    expect(failedCalls).toBeGreaterThan(0);
    runes.recover();

    await popup.clock.runFor(60_000);
    await retry.click();
    await expect(retry).toBeVisible();
    expect(runes.calls.length).toBe(failedCalls);

    await popup.clock.runFor(300_000);
    await retry.click();
    await expect.poll(() => runes.calls.length).toBe(failedCalls + 1);
    await expect(popup.getByText(/unavailable/i)).toHaveCount(0);
  });
});
