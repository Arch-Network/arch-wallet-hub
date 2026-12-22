import { test, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, extensionId, launchExtension, writeKeystore } from "./harness";

const TAPROOT = "bc1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";
const PUBKEY_HEX = "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116";
const ARCH_ADDRESS = "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7";

type PrimeMockScenario = "active" | "critical" | "empty";

function walletState(network: "mainnet" | "testnet4") {
  const account = {
    id: "prime-account",
    label: "Main Wallet",
    btcAddress: TAPROOT,
    publicKeyHex: PUBKEY_HEX,
    archAddress: ARCH_ADDRESS,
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
    network,
    activeAccountId: account.id,
    accounts: [account],
    localSeeds: {
      [account.id]:
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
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
}

/**
 * Intercept https://app.arch.network/api/* inside the MV3 service worker so
 * tests stay deterministic and never hit the live network.
 */
async function installPrimeWorkerMock(worker: Worker, scenario: PrimeMockScenario): Promise<void> {
  await worker.evaluate((mode: PrimeMockScenario) => {
    const g = globalThis as unknown as {
      __origFetch?: typeof fetch;
      __primeMockScenario?: PrimeMockScenario;
    };
    g.__primeMockScenario = mode;
    if (g.__origFetch) return;
    g.__origFetch = globalThis.fetch.bind(globalThis);

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith("https://app.arch.network/api/")) {
        return g.__origFetch!(input, init);
      }

      const activeMode = g.__primeMockScenario ?? "empty";
      if (url.endsWith("/api/perps/v1/info")) {
        return json({ collateral_decimals: 6, network: "mainnet" });
      }
      if (url.endsWith("/api/perps/v2/markets")) {
        return json([
          { market: 0, symbol: "BTC-PERP", lots_per_unit: 1000, initial_margin_ppm: 50_000 },
          { market: 1, symbol: "SOL-PERP", lots_per_unit: 100, initial_margin_ppm: 100_000 },
        ]);
      }
      if (url.endsWith("/api/deposit/readyz")) {
        return json({
          ready: true,
          holds: [],
          current: { paused: { deposits: false, withdrawals: false }, low_liquidity: false },
        });
      }
      if (url.includes("/api/deposit/v1/history/")) {
        if (activeMode === "active") {
          return json({
            complete: true,
            items: [
              {
                kind: "deposit",
                outpoint: "e2e-tx:0",
                gross_amount_sats: "5000000",
                route: { destination: "wallet" },
                observation: { state: "confirming", confirmations: 1, value_sats: "5000000" },
              },
            ],
          });
        }
        return json({ complete: true, items: [] });
      }
      if (url.includes("/api/perps/v1/account")) {
        if (activeMode === "empty") {
          return json({ error: "unknown_account", message: "the account does not exist on chain" }, 422);
        }
        if (activeMode === "critical") {
          return json({
            settled: 3_553_400_000,
            pending: 0,
            equity: 2_140_800_000,
            initial_margin: 1_802_700_000,
            maintenance_margin: 1_802_700_000,
            free_collateral: 338_100_000,
            cash_withdrawable: 0,
            maintenance_backing: 2_140_973_872,
            cross_cash: 0,
            locked: 0,
            leverage: { "0": 1840 },
            orders: [],
            positions: [
              {
                market: 0,
                size: 800,
                entry_price: 47_135_750,
                mark_price: 45_370_000,
                unrealized_pnl: -1_412_600_000,
                isolated: true,
                margin: 1_970_000_000,
                liquidation_price: 44_190_000,
              },
            ],
          });
        }
        return json({
          settled: 14_000_000_000,
          pending: 178_320_000,
          equity: 14_820_500_000,
          initial_margin: 3_726_300_000,
          maintenance_margin: 1_863_150_000,
          free_collateral: 11_094_200_000,
          cash_withdrawable: 10_452_020_000,
          maintenance_backing: 10_125_815_218,
          cross_cash: 0,
          locked: 0,
          leverage: { "0": 500 },
          orders: [{ id: "ord-1" }],
          positions: [
            {
              market: 0,
              size: 150,
              entry_price: 44_120_000,
              mark_price: 45_370_000,
              unrealized_pnl: 518_400_000,
              isolated: false,
              margin: 0,
              liquidation_price: 31_420_000,
            },
            {
              market: 1,
              size: -1250,
              entry_price: 584_200,
              mark_price: 578_300,
              unrealized_pnl: 123_780_000,
              isolated: true,
              margin: 180_000_000,
              liquidation_price: 712_500,
            },
          ],
        });
      }
      return json({ error: "not_found" }, 404);
    };
  }, scenario);
}

async function getBadgeText(worker: Worker): Promise<string> {
  return worker.evaluate(() => chrome.action.getBadgeText({}));
}

test.describe("Arch Prime read-only portfolio & badge alerts", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let worker: Worker;
  let baseUrl: string;

  test.beforeEach(async () => {
    context = await launchExtension("light");
    await new FakeHub({ [TAPROOT]: 42_500_000, [ARCH_ADDRESS]: 125_400_000_000 }).install(context);
    const id = await extensionId(context);
    [worker] = context.serviceWorkers();
    baseUrl = `chrome-extension://${id}/popup.html`;
    popup = await context.newPage();
  });

  test.afterEach(async () => {
    await context.close();
  });

  test("shows slim Dashboard link and Testnet notice on Testnet4", async () => {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, walletState("testnet4"), true);
    await popup.reload();

    const slimCard = popup.getByTestId("prime-summary-slim");
    await expect(slimCard).toBeVisible();
    await expect(slimCard).toContainText("Mainnet only");

    // Bottom nav has 6 tabs with Prime and NFTs
    const navButtons = popup.locator(".app-nav button");
    await expect(navButtons).toHaveCount(6);
    await expect(navButtons.nth(1)).toHaveText("Prime");
    await expect(navButtons.nth(3)).toHaveText("NFTs");

    await slimCard.click();
    await expect(popup.getByTestId("prime-testnet-notice")).toBeVisible();
    await expect(popup.getByText("Arch Prime is on Mainnet")).toBeVisible();
    expect(await getBadgeText(worker)).toBe("");
  });

  test("renders active Mainnet summary on Dashboard and full /prime page", async () => {
    await installPrimeWorkerMock(worker, "active");
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, walletState("mainnet"), true);
    await popup.reload();

    const card = popup.getByTestId("prime-summary-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("$14,820.50");
    await expect(card).toContainText("+$642.18 PnL");
    await expect(card).toContainText("Healthy");
    await expect(card).toContainText("1 bridge pending");

    await card.click();
    await expect(popup.getByTestId("prime-active-view")).toBeVisible();
    await expect(popup.getByText("BTC-PERP")).toBeVisible();
    await expect(popup.getByText("SOL-PERP")).toBeVisible();
    await expect(popup.getByText("Deposit 0.05000000 BTC")).toBeVisible();
    await expect(popup.getByRole("link", { name: /Open Arch Prime/i })).toHaveAttribute(
      "href",
      "https://app.arch.network",
    );
    expect(await getBadgeText(worker)).toBe("");
  });

  test("raises critical badge alert, respects Settings opt-out, and clears immediately on lock", async () => {
    await installPrimeWorkerMock(worker, "critical");
    await popup.goto(`${baseUrl}#/prime`);
    await writeKeystore(popup, walletState("mainnet"), true);
    await popup.reload();

    await expect(popup.getByTestId("prime-risk-banner")).toBeVisible();
    await expect(popup.getByText("High liquidation risk.")).toBeVisible();
    await expect.poll(() => getBadgeText(worker)).toBe("!");

    // Opt out in Settings -> clears badge
    await popup.locator(".app-nav button", { hasText: "Settings" }).click();
    const toggle = popup.getByTestId("prime-alerts-toggle");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => getBadgeText(worker)).toBe("");

    // Re-enable -> badge returns
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => getBadgeText(worker)).toBe("!");

    // Lock wallet -> clears badge immediately
    await popup.locator(".header-lock-btn").click();
    await expect.poll(() => getBadgeText(worker)).toBe("");
  });

  test("renders slim Dashboard link and empty state when Mainnet account has no positions", async () => {
    await installPrimeWorkerMock(worker, "empty");
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(popup, walletState("mainnet"), true);
    await popup.reload();

    const slimCard = popup.getByTestId("prime-summary-slim");
    await expect(slimCard).toBeVisible();
    await expect(slimCard).toContainText("View perps & bridge");

    await slimCard.click();
    await expect(popup.getByTestId("prime-empty-state")).toBeVisible();
    await expect(popup.getByText("No active Arch Prime positions")).toBeVisible();
  });
});
