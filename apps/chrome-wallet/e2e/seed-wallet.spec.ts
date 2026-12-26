import * as ecc from "@bitcoinerlab/secp256k1";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import * as bitcoin from "bitcoinjs-lib";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL, outputKey, utxoTxid, type Holdings } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, callVault, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
/** `PHRASE` at m/86'/1'/0'/0/0. */
const TESTNET = {
  btcAddress: "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj",
  publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
  archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
};
/** `PHRASE` at m/86'/0'/0'/0/0: the address the BIP-86 specification lists for this phrase. */
const MAINNET = {
  btcAddress: "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
  archAddress: "EmSUqo46H94WWvL6JdLpnAXyQ76Adwo8nZo65mgXMR6t",
};
/** What earlier versions showed on mainnet: the testnet key written as a mainnet address. */
const LEGACY_MAINNET_ADDRESS = "bc1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqgga2ca";
const ARCH_RECIPIENT = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";

const SEED_ACCOUNT = {
  id: "seed-account",
  label: "Seed Wallet",
  ...TESTNET,
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 0,
};
const EMAIL_ACCOUNT = {
  ...SEED_ACCOUNT,
  id: "email-account",
  label: "Email Wallet",
  btcAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  publicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  archAddress: "11111111111111111111111111111111",
  kind: "turnkey",
  turnkeyResourceId: "e2e-resource",
  organizationId: "e2e-org",
  authMethod: "email",
};
const PASSKEY_ACCOUNT = { ...EMAIL_ACCOUNT, id: "passkey-account", label: "Passkey Wallet", authMethod: "passkey" };
const EXTERNAL_ACCOUNT = {
  ...EMAIL_ACCOUNT,
  id: "external-account",
  label: "Xverse Wallet",
  kind: "external",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "external",
  externalProvider: "xverse",
};

/** The keystore an earlier version (schema 5) left behind. */
function previousVersionState(accounts: Array<{ id: string; kind: string }>, network: "testnet4" | "mainnet") {
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network,
    activeAccountId: accounts[0].id,
    accounts,
    localSeeds: Object.fromEntries(accounts.filter((a) => a.kind === "local").map((a) => [a.id, PHRASE])),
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

/** The signature on the transaction's only input is by the key that owns `address`. */
function spendsFrom(address: string, sats: number, rawTxHex: string): boolean {
  const tx = bitcoin.Transaction.fromHex(rawTxHex);
  const script = bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin);
  const [input] = tx.ins;
  return (
    tx.ins.length === 1 &&
    Buffer.from(input.hash).reverse().toString("hex") === utxoTxid(address) &&
    ecc.verifySchnorr(tx.hashForWitnessV1(0, [script], [BigInt(sats)], 0), outputKey(address), input.witness[0])
  );
}

/** The words on screen, without their numbers. */
async function readPhrase(page: Page): Promise<string> {
  const text = await page.getByRole("group", { name: "Recovery phrase" }).innerText();
  return (text.match(/[a-z]+/g) ?? []).join(" ");
}

test.describe("Recovery-phrase wallets", () => {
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
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  async function startHub(holdings: Holdings = {}): Promise<FakeHub> {
    const hub = new FakeHub(holdings);
    await hub.install(context);
    return hub;
  }

  /** Update to this build from an earlier one, and unlock with the password. */
  async function upgradeAndUnlock(
    accounts: Array<{ id: string; kind: string }>,
    network: "testnet4" | "mainnet",
  ): Promise<void> {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, previousVersionState(accounts, network), false);
    await popup.reload();
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();
  }

  async function expectReceive(btcAddress: string, archAddress: string): Promise<void> {
    await popup.goto(`${baseUrl}#/receive`);
    await popup.getByRole("tab", { name: "Bitcoin" }).click();
    await expect(popup.locator(".receive-address-text")).toHaveText(btcAddress);
    await popup.getByRole("tab", { name: "Arch" }).click();
    await expect(popup.locator(".receive-address-text")).toHaveText(archAddress);
  }

  async function switchToMainnet(): Promise<void> {
    await popup.locator(".network-pill-button").click();
    await popup.locator(".network-menu-item", { hasText: /mainnet/i }).click();
    await popup.getByRole("button", { name: "Switch", exact: true }).click();
    await expect(popup.locator(".network-pill-button")).toHaveText(/mainnet/i);
  }

  async function sendBtc(toAddress: string, amount: string): Promise<void> {
    await popup.goto(`${baseUrl}#/send`);
    await popup.getByRole("button", { name: /bitcoin/i }).click();
    await popup.getByPlaceholder(/^(bc|tb)1p…$/).fill(toAddress);
    await popup.getByPlaceholder("0.00").fill(amount);
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.getByRole("heading", { name: "Review" })).toBeVisible();
    await popup.locator("button.btn-primary").last().click();
  }

  /** Popup windows lose focus for real; Playwright's pages always claim to have it. */
  async function clickAway(page: Page): Promise<void> {
    await page.evaluate(() => {
      document.hasFocus = () => false;
      window.dispatchEvent(new Event("blur"));
    });
  }

  async function startSeedOnboarding(page: Page): Promise<void> {
    await page.locator(".onboarding-choice-card-title", { hasText: "Create a new wallet" }).click();
    await page.getByText("Recovery phrase (12 words)").click();
  }

  test("after an upgrade each network shows its own BIP-86 address", async () => {
    await startHub();
    await upgradeAndUnlock([SEED_ACCOUNT], "testnet4");
    await expectReceive(TESTNET.btcAddress, TESTNET.archAddress);
    await switchToMainnet();
    await expectReceive(MAINNET.btcAddress, MAINNET.archAddress);

    // The migrated keystore is what the next unlock reads.
    await popup.locator(".header-lock-btn").click();
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();
    await expectReceive(MAINNET.btcAddress, MAINNET.archAddress);
  });

  test("the mainnet Receive address can be spent from", async () => {
    const hub = await startHub({ [MAINNET.btcAddress]: 100_000 });
    await upgradeAndUnlock([SEED_ACCOUNT], "mainnet");
    await expectReceive(MAINNET.btcAddress, MAINNET.archAddress);

    await sendBtc(LEGACY_MAINNET_ADDRESS, "0.0005");
    await expect.poll(() => hub.broadcasts.length).toBe(1);
    expect(spendsFrom(MAINNET.btcAddress, 100_000, hub.broadcasts[0])).toBe(true);
  });

  test("a deposit at the previous mainnet address is announced and can be spent", async () => {
    const hub = await startHub({ [LEGACY_MAINNET_ADDRESS]: 100_000, [TESTNET.archAddress]: 2_000_000_000 });
    await upgradeAndUnlock([SEED_ACCOUNT], "mainnet");

    await expect(popup.getByText("Your previous Mainnet address holds 0.00100000 BTC, 2.0000 ARCH.")).toBeVisible();
    await popup.getByRole("button", { name: "View previous address" }).click();
    await expect(popup.getByText(/You're viewing this wallet's previous Mainnet address/)).toBeVisible();
    // New deposits still go to the current address.
    await expectReceive(MAINNET.btcAddress, MAINNET.archAddress);

    await sendBtc(MAINNET.btcAddress, "0.0005");
    await expect.poll(() => hub.broadcasts.length).toBe(1);
    expect(spendsFrom(LEGACY_MAINNET_ADDRESS, 100_000, hub.broadcasts[0])).toBe(true);

    await popup.goto(`${baseUrl}#/dashboard`);
    await popup.getByRole("button", { name: "Back to current address" }).click();
    await expect(popup.getByText(/You're viewing this wallet's previous/)).toBeHidden();
  });

  test("Unlock tells recovery-phrase users what removing the extension costs", async () => {
    const unlockText = async (accounts: Array<{ id: string; kind: string }>) => {
      await popup.goto(`${baseUrl}#/dashboard`);
      await writeKeystore(popup, previousVersionState(accounts, "testnet4"), true);
      await popup.reload();
      await popup.locator(".header-lock-btn").click();
      await expect(popup.getByText(/Forgot your password\?/).first()).toBeVisible();
      return popup.locator("body").innerText();
    };
    await startHub();
    const deletesPhrase = /removing the extension,? permanently deletes the only copy unless you backed it up/i;
    const safeElsewhere = /stay safe in the external wallet/i;
    const byEmail = /recovery email you set during onboarding/i;

    const seedOnly = await unlockText([SEED_ACCOUNT]);
    expect(seedOnly).toMatch(deletesPhrase);
    expect(seedOnly).not.toMatch(safeElsewhere);
    expect(seedOnly).not.toMatch(byEmail);

    const externalOnly = await unlockText([EXTERNAL_ACCOUNT]);
    expect(externalOnly).toMatch(safeElsewhere);
    expect(externalOnly).not.toMatch(deletesPhrase);

    for (const account of [EMAIL_ACCOUNT, PASSKEY_ACCOUNT]) {
      const text = await unlockText([account]);
      expect(text).toMatch(byEmail);
      expect(text).not.toMatch(deletesPhrase);
    }

    // Straight after the update nothing has recorded which kinds the locked keystore holds.
    await writeKeystore(popup, previousVersionState([SEED_ACCOUNT], "testnet4"), false);
    await popup.evaluate(() => chrome.storage.local.set({ arch_wallet_has_recoverable_account_hint: false }));
    await popup.reload();
    await expect(popup.getByText(deletesPhrase)).toBeVisible();
    await expect(popup.getByText(safeElsewhere)).toHaveCount(0);

    const seedAndEmail = await unlockText([EMAIL_ACCOUNT, SEED_ACCOUNT]);
    expect(seedAndEmail).toMatch(byEmail);
    expect(seedAndEmail).toMatch(deletesPhrase);
  });

  test("Settings offers email recovery only to wallets that have it", async () => {
    const recoverByEmail = popup.getByRole("button", { name: /add or replace passkey|re-verify email signing|test OTP/i });
    const showPhrase = popup.getByRole("button", { name: "Show recovery phrase" });
    const openSettings = async (accounts: Array<{ id: string; kind: string }>) => {
      await popup.goto(`${baseUrl}#/settings`);
      await writeKeystore(popup, previousVersionState(accounts, "testnet4"), true);
      await popup.reload();
      await expect(popup.getByText("Lock wallet", { exact: true })).toBeVisible();
    };
    await startHub();

    await openSettings([SEED_ACCOUNT]);
    await expect(showPhrase).toBeVisible();
    await expect(recoverByEmail).toHaveCount(0);

    await openSettings([EXTERNAL_ACCOUNT]);
    await expect(showPhrase).toHaveCount(0);
    await expect(recoverByEmail).toHaveCount(0);

    for (const account of [EMAIL_ACCOUNT, PASSKEY_ACCOUNT]) {
      await openSettings([account]);
      await expect(recoverByEmail).toHaveCount(2);
      await expect(showPhrase).toHaveCount(0);
    }
  });

  test("sends ARCH through a Hub that requires a session", async () => {
    const hub = await startHub({ [TESTNET.archAddress]: 5_000_000_000 });
    await upgradeAndUnlock([SEED_ACCOUNT], "testnet4");

    await popup.goto(`${baseUrl}#/send`);
    await popup.getByRole("button", { name: /arch/i }).first().click();
    await popup.getByPlaceholder("Base58 address").fill(ARCH_RECIPIENT);
    await popup.getByPlaceholder("0.00").fill("0.001");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.locator("button.btn-primary").last().click();

    const installId = await popup.evaluate(
      async () => (await chrome.storage.local.get("arch_wallet_install_id")).arch_wallet_install_id,
    );
    const sent = {
      externalUserId: `${installId}:${TESTNET.btcAddress}`,
      from: TESTNET.archAddress,
      to: ARCH_RECIPIENT,
      lamports: "1000000",
    };
    await expect.poll(() => hub.transfers).toEqual([sent]);
    await expect(popup.getByText(/transaction is now broadcasting on the Arch network/)).toBeVisible();
    expect(hub.refused.filter((line) => !line.includes("No linked wallet"))).toEqual([]);
  });

  test("approves a dapp's ARCH transfer on mainnet", async () => {
    const hub = await startHub({ [MAINNET.archAddress]: 5_000_000_000 });
    await upgradeAndUnlock([SEED_ACCOUNT], "mainnet");
    const dapp = await openDapp(context);

    const approve = async (call: string) => {
      const opened = context.waitForEvent("page");
      await dapp.evaluate((call) => {
        (window as any).__result = undefined;
        const arch = (window as any).arch;
        const pending = call === "connect" ? arch.connect() : arch.sendTransfer(JSON.parse(call));
        pending.then(
          (value: unknown) => ((window as any).__result = value),
          (error: Error) => ((window as any).__result = error.message),
        );
      }, call);
      await (await opened).getByRole("button", { name: "Approve" }).click();
      await expect.poll(() => dapp.evaluate(() => (window as any).__result)).toBeTruthy();
      return dapp.evaluate(() => (window as any).__result);
    };

    expect(await approve("connect")).toMatchObject({
      address: MAINNET.btcAddress,
      archAddress: MAINNET.archAddress,
    });
    expect(await approve(JSON.stringify({ to: ARCH_RECIPIENT, lamports: "1000" }))).toMatchObject({
      txid: "cd".repeat(32),
    });
    expect(hub.transfers).toMatchObject([{ from: MAINNET.archAddress, to: ARCH_RECIPIENT, lamports: "1000" }]);
  });

  test("Settings shows the phrase only after the password is entered again", async () => {
    await startHub();
    await upgradeAndUnlock([SEED_ACCOUNT], "testnet4");
    await popup.goto(`${baseUrl}#/settings`);

    await popup.getByRole("button", { name: "Show recovery phrase" }).click();
    await popup.locator("#show-phrase-password").fill("wrong-password");
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect(popup.getByText("Incorrect password")).toBeVisible();
    await expect(popup.locator("body")).not.toContainText("abandon");

    await popup.locator("#show-phrase-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect.poll(() => readPhrase(popup)).toBe(PHRASE);

    // Writing it down in another window doesn't lose it.
    await clickAway(popup);
    await popup.waitForTimeout(2_500);
    expect(popup.isClosed()).toBe(false);

    await popup.getByRole("button", { name: "Hide recovery phrase" }).click();
    await expect(popup.locator("body")).not.toContainText("abandon");
    await clickAway(popup);
    await expect.poll(() => popup.isClosed()).toBe(true);
  });

  test("clicking away while backing up a new phrase keeps the window and the phrase", async () => {
    await startHub();
    await popup.goto(baseUrl);
    await startSeedOnboarding(popup);
    const phrase = await readPhrase(popup);
    expect(phrase.split(" ")).toHaveLength(12);

    // Longer than the opening grace period plus the blur check.
    await popup.waitForTimeout(1_000);
    await clickAway(popup);
    await popup.waitForTimeout(2_500);
    expect(popup.isClosed()).toBe(false);
    expect(await readPhrase(popup)).toBe(phrase);
  });

  test("clicking away before a phrase is chosen still closes the window", async () => {
    await startHub();
    await popup.goto(baseUrl);
    await expect(popup.locator(".onboarding-choice-card-title").first()).toBeVisible();
    await popup.waitForTimeout(1_000);
    await clickAway(popup);
    await expect.poll(() => popup.isClosed()).toBe(true);
  });

  test("a new wallet starts on mainnet and can switch to testnet and back", async () => {
    await startHub();
    // What the indexer says about an Arch account that was never funded.
    await context.route(`${HUB_URL}/**/arch/accounts/*`, (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: '{"message":"Account not found"}' }),
    );
    await popup.goto(baseUrl);
    await startSeedOnboarding(popup);
    await popup.getByRole("button", { name: "Import existing" }).click();
    await popup.locator("#onboarding-seed-import").fill(PHRASE);
    await popup.locator("button.btn-primary").last().click();
    await popup.locator("#onboarding-password").fill(PASSWORD);
    await popup.locator("#onboarding-password-confirm").fill(PASSWORD);
    await popup.locator("button.btn-primary").last().click();

    await expect(popup.locator(".network-pill-button")).toHaveText(/mainnet/i);
    // Test builds have no Hub key, and nothing loads without one.
    await callVault(popup, "setHubConfig", HUB_URL, "e2e-key");
    await popup.reload();
    await expect(popup.getByRole("button", { name: "All tokens" })).toBeVisible();
    await expect(popup.getByRole("button", { name: "Get test ARCH" })).toHaveCount(0);
    await expect(popup.getByText("Unavailable")).toHaveCount(0);
    await expectReceive(MAINNET.btcAddress, MAINNET.archAddress);

    await popup.locator(".network-pill-button").click();
    await popup.locator(".network-menu-item", { hasText: /testnet/i }).click();
    await expect(popup.locator(".network-pill-button")).toHaveText(/testnet/i);
    await expectReceive(TESTNET.btcAddress, TESTNET.archAddress);
    await switchToMainnet();
  });

  test("adding a phrase to an existing install finishes on the dashboard", async () => {
    await startHub();
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, previousVersionState([EMAIL_ACCOUNT], "testnet4"), true);
    await popup.reload();
    await expect(popup.locator(".app-container")).toBeVisible();

    await popup.goto(`${baseUrl}#/add-wallet`);
    await startSeedOnboarding(popup);
    await popup.getByRole("button", { name: "Import existing" }).click();
    await popup.locator("#onboarding-seed-import").fill(PHRASE);
    await popup.locator("button.btn-primary").last().click();
    await expect(popup).toHaveURL(/#\/dashboard/);
    await expectReceive(TESTNET.btcAddress, TESTNET.archAddress);
  });
});
