/**
 * Events from the built extension: a connected page hears what the user
 * does in the wallet, and a page that never connected hears nothing.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const TESTNET_ADDRESS = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";

const account = (id: string, label: string, btcAddress: string) => ({
  id,
  label,
  btcAddress,
  publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
  archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 0,
});

const WALLET = {
  schemaVersion: 5,
  initialized: true,
  locked: false,
  network: "testnet4",
  activeAccountId: "first",
  accounts: [
    account("first", "First", TESTNET_ADDRESS),
    account("second", "Second", "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m"),
  ],
  localSeeds: {
    first: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    second: "legal winner thank year wave sausage worth useful legal winner thank yellow",
  },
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

/** Everything the wallet pushes at a page: provider events, and the raw messages behind them. */
function listen(page: Page) {
  return page.evaluate(() => {
    const w = window as any;
    w.heard = [];
    w.raw = [];
    for (const name of ["disconnect", "lock", "unlock", "networkChanged", "accountChanged"]) {
      w.arch.on(name, (data: any) => w.heard.push([name, data?.address ?? data ?? null]));
    }
    window.addEventListener("message", (e) => {
      if (e.data?.channel === "arch-wallet-provider" && e.data.event) w.raw.push(e.data.event);
    });
  });
}

async function openStranger(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.route("https://e2e-stranger.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Stranger</title>" }),
  );
  await page.goto("https://e2e-stranger.test/");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).arch))).toBe(true);
  return page;
}

test.describe("Dapp events", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  test("a connected page follows the wallet, and a stranger hears nothing", async () => {
    const context = await launchExtension();
    try {
      await new FakeHub({}).install(context);
      const wallet = await context.newPage();
      await wallet.goto(`chrome-extension://${await extensionId(context)}/popup.html#/dashboard`);
      await writeKeystore(wallet, WALLET, true);
      await wallet.reload();

      const dapp = await openDapp(context);
      const stranger = await openStranger(context);
      await listen(dapp);
      await listen(stranger);
      const heard = () => dapp.evaluate(() => (window as any).heard.splice(0));
      const expectHeard = async (expected: unknown[]) => {
        const seen: unknown[] = [];
        await expect
          .poll(async () => (seen.push(...(await heard())), seen), { timeout: 10_000 })
          .toEqual(expected);
      };

      const opened = context.waitForEvent("page");
      const connecting = dapp.evaluate(() => (window as any).arch.connect());
      const approve = await opened;
      await approve.getByRole("button", { name: /^(Connect|Approve)$/ }).click();
      expect(await connecting).toMatchObject({ address: TESTNET_ADDRESS, network: "testnet4" });
      await expectHeard([["accountChanged", TESTNET_ADDRESS]]);

      await wallet.bringToFront();
      await wallet.getByTitle("Switch network").click();
      await wallet.getByRole("option", { name: /Mainnet/ }).click();
      await wallet.getByRole("button", { name: "Switch", exact: true }).click();
      await expectHeard([
        ["networkChanged", "mainnet"],
        ["accountChanged", expect.stringMatching(/^bc1p/)],
      ]);

      const chooseWallet = async (label: string) => {
        await wallet.locator(".account-switcher-btn").click();
        await wallet.getByRole("menuitemradio", { name: new RegExp(label) }).click();
      };
      await chooseWallet("Second");
      await expectHeard([["accountChanged", null]]);
      await chooseWallet("First");
      await expectHeard([["accountChanged", expect.stringMatching(/^bc1p/)]]);

      await wallet.getByRole("button", { name: "Lock wallet" }).click();
      await expectHeard([["lock", null]]);
      await wallet.locator('input[type="password"]').fill(PASSWORD);
      await wallet.getByRole("button", { name: "Unlock", exact: true }).click();
      await expectHeard([["unlock", null]]);

      expect(await stranger.evaluate(() => [(window as any).heard, (window as any).raw])).toEqual([[], []]);
    } finally {
      await context.close();
    }
  });
});
