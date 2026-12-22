/**
 * The bundle split seen from the built extension: web pages get the
 * provider without the external-wallet connector, the connector window
 * gets the connector on demand, and popup screens load when first shown.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const TAPROOT = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";

/** Just enough of Xverse for sats-connect's `getAddress`. */
const FAKE_XVERSE_PAGE = `<!doctype html><title>E2E connector</title><script>
  window.XverseProviders = { BitcoinProvider: { connect: async () => ({ addresses: [
    { purpose: "payment", address: "${TAPROOT}", publicKey: "02aa", addressType: "p2tr" },
    { purpose: "ordinals", address: "${TAPROOT}", publicKey: "02aa", addressType: "p2tr" },
  ] }) } };
</script>`;

test.describe("Split bundles", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;

  test.beforeEach(async () => {
    context = await launchExtension();
    await new FakeHub({}).install(context);
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  test("a web page gets the provider but not the external-wallet connector", async () => {
    const dapp = await openDapp(context);
    const answered = await dapp.evaluate(async () => {
      const channel = "arch-wallet-external-wallet";
      let reply = false;
      window.addEventListener("message", (e) => {
        if (e.data?.channel === channel && e.data.direction === "to-content") reply = true;
      });
      window.postMessage(
        {
          channel,
          direction: "to-page",
          id: "probe",
          request: { provider: "xverse", method: "connect", args: { network: "testnet4" } },
        },
        window.location.origin,
      );
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return reply;
    });
    expect(answered).toBe(false);
  });

  test("the connector window reaches Xverse, again after a reload", async () => {
    // A real server: Playwright routes don't see a window the service worker opens.
    const hub = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" }).end(FAKE_XVERSE_PAGE);
    });
    await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
    const hubBaseUrl = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
    try {
      await popup.goto(baseUrl);
      await writeKeystore(popup, unlockedWallet(hubBaseUrl), true);
      const connect = () =>
        popup.evaluate(() =>
          chrome.runtime.sendMessage({
            type: "EXTERNAL_WALLET_REQUEST",
            request: { provider: "xverse", method: "connect", args: { network: "testnet4" } },
          }),
        );
      const linked = { success: true, data: expect.objectContaining({ provider: "xverse", address: TAPROOT }) };

      const opened = context.waitForEvent("page");
      const first = connect();
      const connector = await opened;
      expect(await first).toEqual(linked);
      expect(connector.url()).toBe(`${hubBaseUrl}/v1/extension/connect`);

      await connector.reload();
      expect(await connect()).toEqual(linked);
    } finally {
      hub.close();
    }
  });

  test("popup screens load the first time they are shown", async () => {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, unlockedWallet(), true);
    const requested: string[] = [];
    popup.on("request", (request) => requested.push(request.url()));
    await popup.reload();
    await expect(popup.locator(".app-container")).toBeVisible();

    const loaded = (screen: string) => requested.some((url) => url.includes(`/chunks/${screen}-`));
    await expect.poll(() => loaded("Dashboard")).toBe(true);

    const screens = {
      Prime: "/prime",
      PrimeFund: "/prime/fund",
      Send: "/send",
      Receive: "/receive",
      History: "/history",
      Collectibles: "/collectibles",
      TokenList: "/tokens",
      Swap: "/swap",
      Settings: "/settings",
      ExportKey: "/export",
      ImportWallet: "/import",
      AddWatch: "/add-watch",
    };
    for (const [screen, route] of Object.entries(screens)) {
      expect(loaded(screen), `${screen} before visiting ${route}`).toBe(false);
      await popup.evaluate((hash) => (window.location.hash = hash), route);
      await expect.poll(() => loaded(screen), { message: screen }).toBe(true);
      await expect(popup.locator(".app-body > .spinner-center")).toHaveCount(0);
      await expect(popup.getByRole("heading", { name: "Something went wrong" })).toHaveCount(0);
    }
  });
});

function unlockedWallet(hubBaseUrl = HUB_URL) {
  const account = {
    id: "seed-account",
    label: "Seed Wallet",
    btcAddress: TAPROOT,
    publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
    archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
    kind: "local",
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "seed",
    createdAt: 0,
  };
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network: "testnet4",
    activeAccountId: account.id,
    accounts: [account],
    localSeeds: {
      [account.id]: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    },
    connectedSites: {},
    hubBaseUrl,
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
