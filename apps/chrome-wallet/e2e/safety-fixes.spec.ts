import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { SanitizedMessageUtil, SystemInstruction } from "@arch-network/arch-sdk";
import bs58 from "bs58";
import { existsSync } from "node:fs";

import {
  ACCOUNT,
  approvalFor,
  ARCH_RECIPIENT,
  call,
  HOLDINGS,
  settled,
  walletState,
  type SitePermissions,
} from "./dapp-fixtures";
import { FakeHub } from "./fake-hub";
import { EXTENSION_DIR, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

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

test.describe("Failures the wallet must not hide", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;

  const seed = async (site?: SitePermissions, extra: object = {}) => {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, { ...walletState(site), ...extra }, true);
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
    await expect(popup.locator(".send-asset-balance")).toHaveText(["5.25", "0.001"]);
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
    const cap = { spendingLimitSatsPerDay: 2_000_000_000 };
    await seed(cap);
    await popup.evaluate(() => chrome.storage.local.set({ arch_wallet_spend_log: [{ origin: "damaged" }] }));
    const dapp = await openDapp(context);
    const transfer = () => call(dapp, "sendTransfer", { to: ARCH_RECIPIENT, lamports: "1000000" });
    const reject = async (approval: Page) => {
      await approval.getByRole("button", { name: "Reject" }).click();
      await settled(dapp).toMatchObject({ error: expect.stringMatching(/user rejected/i) });
    };

    // Once the worker has taken the log over, writing a new one doesn't help.
    for (let attempt = 0; attempt < 2; attempt++) {
      const approval = await approvalFor(context, transfer);
      await expect(approval.getByText(/record of recent spending was damaged/)).toBeVisible();
      await expect(approval.getByRole("button", { name: "Approve" })).toBeDisabled();
      await reject(approval);
      await popup.evaluate(() => chrome.storage.local.set({ arch_wallet_spend_log: [] }));
    }

    // Once a full window has passed, everything the damaged log held has expired.
    await seed(cap, { spendLedger: { entries: [], incompleteUntil: Date.now() - 1 } });
    const approval = await approvalFor(context, transfer);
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

  test("a transaction sent with its hash is shown, checked against the network and signed", async () => {
    const [me, to] = [ACCOUNT.archAddress, ARCH_RECIPIENT].map((address) => bs58.decode(address));
    const block = "bb".repeat(32);
    const message = SanitizedMessageUtil.createSanitizedMessage(
      [SystemInstruction.transfer(me!, to!, 2_500_000_000n)],
      me!,
      Buffer.from(block, "hex"),
    );
    if (typeof message === "string") throw new Error(message);
    const hash = [...Buffer.from(new TextDecoder().decode(SanitizedMessageUtil.hash(message)), "hex")];
    const bytes = [...SanitizedMessageUtil.serialize(message)];
    const asked: unknown[] = [];
    await context.route("https://rpc.testnet.arch.network/**", (route) => {
      asked.push(route.request().postDataJSON().params);
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: {} }) });
    });

    await seed({});
    const dapp = await openDapp(context);
    const sign = (sent: number[]) =>
      dapp.evaluate(
        ([hash, sent]) => {
          const w = window as any;
          w.arch.signArchMessageHash(Uint8Array.from(hash!), Uint8Array.from(sent!)).then(
            (value: unknown) => (w.__result = { value }),
            (error: Error) => (w.__result = { error: error.message }),
          );
        },
        [hash, sent],
      );

    // Another transaction under the same hash never reaches the user.
    await sign([...bytes.slice(0, -1), 1]);
    await settled(dapp).toEqual({ error: expect.stringContaining("doesn't match the hash to sign") });
    await dapp.evaluate(() => delete (window as any).__result);

    const approval = await approvalFor(context, () => sign(bytes));
    await expect(approval.locator(".tx-step")).toContainText("2.5 ARCH");
    await expect(approval.getByText("The transaction is only valid here.")).toBeVisible();
    await expect(approval.getByRole("group", { name: /signing warning/i })).toHaveCount(0);
    expect(asked).toContain(block);
    await approval.getByRole("button", { name: "Approve" }).click();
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
