import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as bitcoin from "bitcoinjs-lib";
import { existsSync } from "node:fs";

import { MNEMONIC, SEED_KEYS, USER } from "../src/prime/__tests__/bridge-fixtures";
import { PRIME_BADGE_ALERTS_KEY } from "../src/prime/types";
import bs58 from "bs58";
import { FakeHub, HUB_URL } from "./fake-hub";
import { ADDRESS, AUSD_ADDRESS, AUSD_TOKEN, FakePrime, PAYOUT_TXID, VAULT_ADDRESS } from "./fake-prime";
import { callVault, EXTENSION_DIR, extensionId, launchExtension, writeKeystore } from "./harness";

const DESTINATION = bitcoin.payments.p2wpkh({ hash: new Uint8Array(20).fill(9) }).address!;

function walletState(network: "mainnet" | "testnet4" = "mainnet", kind: "local" | "watch" = "local") {
  const { btcAddress, publicKeyHex } = SEED_KEYS[network];
  const account = {
    id: "prime-account",
    label: "Main Wallet",
    btcAddress,
    publicKeyHex,
    archAddress: bs58.encode(USER),
    kind,
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "seed",
    createdAt: 0,
  };
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network,
    activeAccountId: account.id,
    accounts: [account],
    localSeeds: kind === "local" ? { [account.id]: MNEMONIC } : {},
    connectedSites: {},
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

test.describe("Arch Prime funding", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let hub: FakeHub;
  let prime: FakePrime;
  let baseUrl: string;

  test.beforeEach(async () => {
    context = await launchExtension("light");
    hub = new FakeHub({ [ADDRESS]: 42_500_000 });
    prime = new FakePrime();
    await hub.install(context);
    await prime.install(context);
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  async function open(route: string, state = walletState()): Promise<void> {
    await popup.goto(`${baseUrl}#${route}`);
    await writeKeystore(popup, state, true);
    await popup.reload();
  }

  const amount = () => popup.getByLabel("Amount", { exact: true });
  const button = (name: string | RegExp) => popup.getByRole("button", { name });

  test("opens from Home", async () => {
    await open("/dashboard");
    await button("Fund Prime").click();
    await expect(amount()).toBeVisible();
    await button("Back").click();
    await expect(popup.getByTestId("prime-empty-state")).toBeVisible();
  });

  test("deposits BTC after a review, from the Prime page", async () => {
    await open("/prime");
    await expect(popup.getByTestId("prime-empty-state")).toBeVisible();
    await button("Deposit / Fund").click();

    await expect(popup.getByText("Available 0.425 BTC")).toBeVisible();
    await amount().fill("0.05");
    await button("Review deposit").click();

    const review = popup.getByTestId("prime-fund-review");
    await expect(review).toContainText("0.05 BTC");
    await expect(review).toContainText(ADDRESS);
    await expect(review).toContainText(VAULT_ADDRESS);
    await expect(review).toContainText("0.04999 aBTC");
    await expect(popup.getByRole("group", { name: "Action" })).toHaveCount(0);
    expect(hub.broadcasts).toEqual([]);

    // A second click can't send it again.
    await button("Confirm and sign").dblclick();
    await expect(popup.getByTestId("prime-fund-sent")).toContainText("3 Bitcoin confirmations");
    expect(hub.broadcasts).toHaveLength(1);

    const tx = bitcoin.Transaction.fromHex(hub.broadcasts[0]!);
    const paid = tx.outs.map((out) => [bitcoin.address.fromOutputScript(out.script), Number(out.value)]);
    expect(paid[0]).toEqual([VAULT_ADDRESS, 5_000_000]);
    expect(paid[1]![0]).toBe(ADDRESS);
    await expect(popup.getByRole("link", { name: "View Bitcoin transaction" })).toHaveAttribute(
      "href",
      `https://mempool.space/tx/${tx.getId()}`,
    );
  });

  test("withdraws BTC after a review and follows the payout", async () => {
    await open("/prime/fund?tab=withdraw");
    await expect(popup.getByText("Available 0.05 aBTC")).toBeVisible();
    await amount().fill("0.02");
    await popup.getByLabel("Bitcoin address").fill(DESTINATION);
    await button("Review withdrawal").click();

    const review = popup.getByTestId("prime-fund-review");
    await expect(review).toContainText("0.02 aBTC");
    await expect(review).toContainText(DESTINATION);
    await expect(review).toContainText("About 0.000005 BTC");
    expect(prime.admitted).toEqual([]);

    await button("Confirm and sign").click();
    await expect(popup.getByTestId("prime-fund-sent")).toContainText("Status: Settled");
    expect(prime.admitted).toEqual([
      { amountSats: 2_000_000, scriptHex: Buffer.from(bitcoin.address.toOutputScript(DESTINATION)).toString("hex") },
    ]);
    await expect(popup.getByRole("link", { name: "View Bitcoin transaction" })).toHaveAttribute(
      "href",
      `https://mempool.space/tx/${PAYOUT_TXID}`,
    );

    await button("View bridge activity").click();
    await expect(popup.getByText("Withdrawal 0.02000000 BTC")).toBeVisible();
  });

  test("offers no retry when a withdrawal's outcome isn't known", async () => {
    prime.failures["/deposit/v1/withdrawals/admit"] = [502, {}];
    await open("/prime/fund?tab=withdraw");
    await amount().fill("0.02");
    await popup.getByLabel("Bitcoin address").fill(DESTINATION);
    await button("Review withdrawal").click();
    await button("Confirm and sign").click();

    await expect(popup.getByTestId("prime-fund-unknown")).toContainText("Don't withdraw again");
    await expect(button(/try again|retry|confirm/i)).toHaveCount(0);
  });

  test("keeps an unknown deposit on screen until it is dismissed", async () => {
    let broadcasts = 0;
    await context.route(
      (url) => url.href.startsWith(HUB_URL) && url.pathname.includes("/btc/tx"),
      (route) => {
        if (route.request().method() === "POST") broadcasts++;
        // The broadcast and the lookup that would settle it both fail.
        const message = "Indexer error 500 Bad (https://i.test): no";
        return route.fulfill({
          status: 502,
          contentType: "application/json",
          body: JSON.stringify({ statusCode: 502, error: "BadGateway", message }),
        });
      },
    );
    await open("/prime/fund");
    await amount().fill("0.05");
    await button("Review deposit").click();
    await button("Confirm and sign").click();
    const unknown = popup.getByTestId("prime-fund-unknown");
    await expect(unknown).toContainText("may have been sent");

    await button("Withdraw").click();
    await expect(popup.getByLabel("Bitcoin address")).toBeVisible();
    await button("Deposit").click();
    await expect(unknown).toBeVisible();

    await button("View bridge activity").click();
    await expect(popup.getByTestId("prime-empty-state")).toBeVisible();
    await popup.goto(`${baseUrl}#/prime/fund`);
    await expect(unknown).toBeVisible();
    await expect(button("Review deposit")).toHaveCount(0);

    await button("I've checked, dismiss").click();
    await expect(amount()).toBeVisible();
    expect(broadcasts).toBe(1);
  });

  test("holds Back and the navigation while a send is in flight", async () => {
    let answer!: () => void;
    prime.admitReply = new Promise((resolve) => (answer = resolve));
    // The popup has no navigation here; a wide side panel keeps its sidebar.
    await popup.setViewportSize({ width: 900, height: 700 });
    baseUrl = baseUrl.replace("popup.html", "sidepanel.html");
    await open("/prime/fund?tab=withdraw");
    await amount().fill("0.02");
    await popup.getByLabel("Bitcoin address").fill(DESTINATION);
    await button("Review withdrawal").click();
    const nav = popup.locator(".app-sidebar").getByRole("button");
    await expect(nav.first()).toBeEnabled();

    await button("Confirm and sign").click();
    await expect.poll(() => prime.admitted.length).toBe(1);
    await expect(popup.getByRole("button", { name: "Back", exact: true }).first()).toBeDisabled();
    for (const item of await nav.all()) await expect(item).toBeDisabled();

    answer();
    await expect(popup.getByTestId("prime-fund-sent")).toBeVisible();
    await expect(nav.first()).toBeEnabled();
  });

  test("asks the bridge a few times and then leaves it alone", async () => {
    await open("/settings");
    // The toolbar badge reads the same hosts.
    await popup.evaluate((key) => chrome.storage.local.set({ [key]: false }), PRIME_BADGE_ALERTS_KEY);
    await popup.waitForTimeout(1_000);
    for (const query of ["", "?tab=withdraw", "?asset=ausd"]) {
      await popup.goto(`${baseUrl}#/settings`);
      prime.calls.length = 0;
      await popup.goto(`${baseUrl}#/prime/fund${query}`);
      await popup.waitForTimeout(2_000);
      expect(prime.calls.length, query).toBeGreaterThan(0);
      expect(prime.calls.length, query).toBeLessThanOrEqual(4);
    }
  });

  test("says why the bridge can't be read, and offers a retry", async () => {
    prime.failures["/deposit/readyz"] = [451, { error: "region_restricted" }];
    prime.failures["/ausd-bridge/config"] = [451, {}];
    await open("/prime/fund");
    const alert = popup.getByRole("alert");
    const reopenFunding = async (query: string) => {
      await popup.goto(`${baseUrl}#/settings`);
      await expect(popup.getByRole("group", { name: "Network" })).toBeVisible();
      await popup.goto(`${baseUrl}#/prime/fund${query}`);
    };
    // Let the initial deposit screen mount before navigating to another route.
    for (const query of ["", "?tab=withdraw", "?asset=ausd"]) {
      if (query) await reopenFunding(query);
      await expect(alert).toContainText("isn't available in your region");
      await expect(button("Retry")).toBeVisible();
      await expect(popup.getByText("Checking the bridge")).toHaveCount(0);
    }

    await context.route("https://app.arch.network/api/deposit/readyz", (route) => route.abort());
    await reopenFunding("");
    await expect(alert).toContainText("Arch Prime didn't answer");

    await context.unroute("https://app.arch.network/api/deposit/readyz");
    delete prime.failures["/deposit/readyz"];
    await button("Retry").click();
    await expect(popup.getByText("Checking the bridge")).toHaveCount(0);
    await expect(alert).toHaveCount(0);
  });

  test("shows a USDC address after signing in, and forgets the session on lock", async () => {
    await open("/prime/fund?asset=ausd");
    await button("Perps").click();
    await button("Sign in and show address").click();

    const card = popup.getByTestId("prime-fund-ausd-address");
    await expect(card).toContainText(AUSD_ADDRESS);
    await expect(card).toContainText("10 USDC");
    await expect(card).toContainText("Perps account");
    await expect.poll(() => prime.signedIn).toContain("/ausd-bridge/deposits?route_id=1&limit=20");

    // The token is in no page and in no storage.
    const visible = await popup.evaluate(async () =>
      JSON.stringify([
        document.documentElement.outerHTML,
        await chrome.storage.local.get(null),
        await chrome.storage.session.get(null),
        { ...localStorage },
        { ...sessionStorage },
      ]),
    );
    expect(visible).not.toContain(AUSD_TOKEN);

    const deposits = () =>
      popup.evaluate(() => chrome.runtime.sendMessage({ type: "PRIME_FUND", method: "ausdDeposits", args: [1] }));
    expect(await deposits()).toEqual({ ok: true, value: [] });
    await callVault(popup, "lock");
    expect(await deposits()).toMatchObject({ ok: false, error: { code: "locked" } });
    expect(await callVault(popup, "unlock", "e2e-test-password")).toMatchObject({ ok: true });
    expect(await deposits()).toMatchObject({ ok: false, error: { code: "signin_required" } });
  });

  test("says why it can't fund: paused, region, and what the wallet won't sign", async () => {
    prime.depositsPaused = true;
    await open("/prime/fund");
    await expect(popup.getByTestId("prime-fund-paused")).toContainText("Deposits are paused");
    await amount().fill("0.05");
    await expect(button("Review deposit")).toBeDisabled();

    prime.depositsPaused = false;
    prime.failures["/deposit/v1/watches"] = [451, { error: "region_restricted" }];
    await popup.reload();
    await amount().fill("0.05");
    await button("Review deposit").click();
    await expect(popup.getByRole("alert")).toContainText("isn't available in your region");
    expect(hub.broadcasts).toEqual([]);

    const link = popup.getByTestId("prime-fund-deep-link").getByRole("link");
    await button("Transfer").click();
    await expect(link).toHaveAttribute("href", "https://app.arch.network");
    await button("Withdraw").click();
    await button("aUSD").click();
    await expect(link).toHaveAttribute("href", "https://app.arch.network");
  });

  test("asks nothing of Prime on Testnet4, and offers nothing to a watch-only wallet", async () => {
    await open("/prime/fund", walletState("testnet4"));
    await expect(popup.getByTestId("prime-fund-testnet")).toContainText("Mainnet Only");
    const answer = await popup.evaluate(() =>
      chrome.runtime.sendMessage({ type: "PRIME_FUND", method: "previewBtcDeposit", args: [5_000_000] }),
    );
    expect(answer).toMatchObject({ ok: false, error: { code: "mainnet_only" } });
    expect(prime.calls).toEqual([]);

    await open("/prime/fund", walletState("mainnet", "watch"));
    await expect(popup.getByTestId("prime-fund-watch-only")).toBeVisible();
    await popup.goto(`${baseUrl}#/prime`);
    await expect(popup.getByTestId("prime-empty-state")).toBeVisible();
    await expect(button("Deposit / Fund")).toHaveCount(0);
  });
});
