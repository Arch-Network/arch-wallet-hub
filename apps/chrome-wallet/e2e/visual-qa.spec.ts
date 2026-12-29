/** Layout and legibility that only a real browser can check: what is on screen, what overlaps, what copies. */
import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { ACCOUNT, approvalFor, ARCH_RECIPIENT, call, HOLDINGS, walletState, type SitePermissions } from "./dapp-fixtures";
import { FakeHub, HUB_URL } from "./fake-hub";
import { STORE_ACCOUNT, storeResponse } from "../screenshots/lib/store-fixtures";
import { EXTENSION_DIR, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const POPUP = { width: 400, height: 600 };
const SHOTS = process.env.VISUAL_QA_SCREENSHOTS;

test.describe("Visual QA", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;

  async function start(colorScheme: "light" | "dark" = "light", holdings = HOLDINGS) {
    context = await launchExtension(colorScheme);
    await new FakeHub(holdings).install(context);
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    popup = await context.newPage();
    await popup.setViewportSize(POPUP);
    await popup.goto(`${baseUrl}#/dashboard`);
  }

  test.afterEach(async () => {
    await context.close();
  });

  async function open(route: string, state: object = walletState()) {
    await writeKeystore(popup, state, true);
    await popup.goto(`${baseUrl}#${route}`);
    await popup.reload();
  }

  const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };

  type Ask = (dapp: Page) => Promise<void>;
  const overCap: Ask = (dapp) => call(dapp, "sendTransfer", { to: ARCH_RECIPIENT, lamports: "3000000000" });
  const tokenTransfer: Ask = (dapp) =>
    call(dapp, "sendTokenTransfer", { mint: ARCH_RECIPIENT, to: ARCH_RECIPIENT, amount: "5" });
  const blindSign: Ask = (dapp) =>
    dapp.evaluate(() => {
      void (window as any).arch.signArchMessageHash(new Uint8Array(32).fill(0xab)).catch(() => {});
    });

  const cases: Array<[string, SitePermissions, Ask, boolean]> = [
    ["over-cap", { spendingLimitSatsPerDay: 1_000_000_000 }, overCap, false],
    ["token-transfer", { spendingLimitSatsPerDay: 100_000_000_000 }, tokenTransfer, true],
    ["blind-sign", { btcSpendingLimitSatsPerDay: 1_000_000 }, blindSign, true],
  ];

  for (const [name, permissions, ask, needsPassword] of cases) {
    test(`400x600 Approve keeps the disabled reason on screen: ${name}`, async () => {
      await start();
      await writeKeystore(popup, walletState(permissions), true);
      const dapp = await openDapp(context);
      const approval = await approvalFor(context, () => ask(dapp));
      await approval.setViewportSize(POPUP);

      const reason = approval.locator(".approve-spend-cap").getByRole("alert");
      await expect(reason).toBeInViewport({ ratio: 1 });
      await expect(approval.locator(".approve-footer .btn-primary")).toBeDisabled();
      const footerTop = (await approval.locator(".approve-footer").boundingBox())!.y;
      const visible = [reason];
      if (needsPassword) visible.push(approval.getByLabel("Wallet password"));
      for (const locator of visible) {
        await expect(locator).toBeInViewport({ ratio: 1 });
        const box = (await locator.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(footerTop);
      }
      expect((await approval.locator(".approve-body").boundingBox())!.height).toBeGreaterThan(150);
      await shot(approval, `m3-approve-400x600-${name}`);
    });
  }

  test("ARCH leads the portfolio and the privacy toggle survives reopening", async () => {
    await start();
    await open("/dashboard");
    await expect(popup.locator(".balance-amount")).toContainText("5.25 ARCH");
    await expect(popup.locator(".dashboard-shell .asset-name").first()).toHaveText("Arch");
    await popup.getByRole("button", { name: "Hide balances" }).click();
    await popup.reload();
    await expect(popup.locator(".balance-amount")).toHaveText("••••••");
    await expect(popup.locator(".dashboard-shell .asset-balance").first()).toBeHidden();
    await popup.getByRole("button", { name: "Show balances" }).click();
    await expect(popup.locator(".dashboard-shell .asset-balance").first()).toBeVisible();
  });

  async function openStoreWallet(routeName: string) {
    await start();
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await context.route(`${HUB_URL}/**`, async (route) => {
      const request = route.request();
      const { status, body } = storeResponse(new URL(request.url()).pathname, request.postDataJSON()?.method);
      await route.fulfill({ status, json: body });
    });
    await open(routeName, {
      ...walletState(), network: "mainnet", accounts: [STORE_ACCOUNT], activeAccountId: STORE_ACCOUNT.id,
    });
  }

  test("four holdings fit Home, align with activity and appear under the right networks in Send", async () => {
    await openStoreWallet("/dashboard");
    const rows = popup.locator(".holdings .asset-row");
    await expect(rows).toHaveCount(4);
    await expect(popup.getByText("Sent ARCH")).toBeVisible();
    await popup.evaluate(() => document.fonts.ready);
    const nav = (await popup.locator(".app-nav").boundingBox())!;
    const last = (await rows.last().boundingBox())!;
    const prime = (await popup.getByTestId("prime-summary-slim").boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(nav.y);
    expect(prime.y).toBeGreaterThanOrEqual(nav.y);

    const art = popup.locator(".balance-art");
    const before = await art.boundingBox();
    await popup.getByRole("button", { name: "Hide balances" }).click();
    await expect(popup.locator(".balance-amount")).toHaveText("••••••");
    expect(await art.boundingBox()).toEqual(before);

    await popup.setViewportSize({ width: 960, height: 720 });
    const first = (await rows.first().boundingBox())!;
    const activity = (await popup.locator(".dashboard-grid .tx-row").first().boundingBox())!;
    expect(Math.abs(first.y - activity.y)).toBeLessThan(1);

    await popup.setViewportSize(POPUP);
    await popup.getByRole("button", { name: "Show balances" }).click();
    await popup.locator(".action-bar").getByRole("button", { name: "Send" }).click();
    const arch = popup.locator(".send-network").filter({ hasText: "Arch Mainnet" });
    const btc = popup.locator(".send-network").filter({ hasText: "Bitcoin Mainnet" });
    await expect(arch.getByText("aBTC", { exact: true })).toBeVisible();
    await expect(btc.getByText("BTC", { exact: true })).toBeVisible();
    await expect(btc.locator(".send-asset-card")).toHaveCount(1);
  });

  test("Send keeps the full recipient, ARCH fee and exact total visible", async () => {
    await openStoreWallet("/send");
    await popup.locator(".send-asset-card").first().click();
    await expect(popup.locator(".send-chain")).toHaveText("Arch Mainnet");
    await popup.getByLabel("Recipient", { exact: true }).fill(ARCH_RECIPIENT);
    await popup.locator("#send-amount").fill("0.000000001");
    await popup.getByRole("button", { name: "Review", exact: true }).click();
    await expect(popup.locator(".transfer-address")).toHaveText(ARCH_RECIPIENT);
    await expect(popup.locator(".review-total-row .value")).toHaveText("0.000005001 ARCH");
    await expect(popup.locator(".review-total-row")).toBeInViewport({ ratio: 1 });
  });

  test("Bitcoin input and fee options fit, with the total above the signing footer", async () => {
    await start("dark");
    await open("/send");
    await popup.locator(".send-asset-card", { hasText: "Bitcoin" }).click();
    await expect(popup.locator(".send-chain")).toHaveText("Bitcoin Testnet4");
    const recipient = popup.locator("#send-recipient");
    await recipient.fill(ACCOUNT.btcAddress);
    const amount = popup.locator("#send-amount");
    await amount.fill("0.00051234");
    await popup.evaluate(() => document.fonts.ready);
    for (const width of [320, 560, 400]) {
      await popup.setViewportSize({ width, height: 600 });
      expect(await recipient.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await amount.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await popup.getByRole("button", { name: "Review", exact: true }).click();
    await expect(popup.locator(".review-total-row .value")).toHaveText("0.00052466 BTC");
    await expect(popup.getByRole("radio")).toHaveCount(3);
    for (const width of [400, 320]) {
      await popup.setViewportSize({ width, height: 600 });
      await expect(popup.locator(".transfer-address")).toBeInViewport({ ratio: 1 });
      const total = (await popup.locator(".review-total-row").boundingBox())!;
      const footer = (await popup.locator(".flow-footer").boundingBox())!;
      // The gradient above the sticky footer can obscure an otherwise visible total.
      const fade = await popup.locator(".flow-footer").evaluate(el => parseFloat(getComputedStyle(el, "::before").height));
      expect(total.y + total.height, `at ${width}px`).toBeLessThanOrEqual(footer.y - fade);
      expect(await popup.getByRole("radio").evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
      await shot(popup, `bitcoin-review-${width}`);
    }
  });

  test("Activity identifies both chains and keeps the selected filter on refresh", async () => {
    await openStoreWallet("/history");
    const sent = popup.locator(".tx-row", { hasText: "Sent ARCH" });
    const btc = popup.locator(".tx-row", { hasText: "Sent BTC" });
    await expect(sent.getByRole("img", { name: "Arch" })).toBeVisible();
    await expect(btc.getByRole("img", { name: "Bitcoin" })).toBeVisible();
    await expect(btc).toHaveAttribute("target", "_blank");
    await btc.focus();
    await expect(btc.locator(".tx-external")).toHaveCSS("opacity", "1");
    const filter = popup.locator(".history-filter").getByRole("button", { name: "Bitcoin" });
    await filter.click();
    await popup.getByRole("button", { name: "Refresh activity" }).click();
    await expect(popup.locator(".history-refresh")).toBeEnabled();
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    await expect(sent).toHaveCount(0);
    await expect(btc).toBeVisible();
    await expect(btc.locator(".tx-network")).toHaveCount(0);
  });

  test("a long ARCH balance and its unit fit on one line, including beside the sidebar", async () => {
    await start("dark", { ...HOLDINGS, [ACCOUNT.archAddress]: 8_888_888_888_888_888 });
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await open("/dashboard");
    const balance = popup.locator(".balance-amount");
    await expect(balance).toContainText("8,888,888.888888888 ARCH");
    await popup.evaluate(() => document.fonts.ready);
    for (const width of [320, 400, 560, 960]) {
      await popup.setViewportSize({ width, height: 600 });
      await shot(popup, `home-long-${width}`);
      const digits = (await balance.locator(".rolling-number-reels").boundingBox())!;
      const unit = (await balance.locator(".balance-unit").boundingBox())!;
      const card = (await popup.locator(".balance-hero").boundingBox())!;
      expect(unit.y, `at ${width}px`).toBeLessThan(digits.y + digits.height);
      expect(unit.x, `at ${width}px`).toBeGreaterThanOrEqual(digits.x + digits.width - 1);
      expect(unit.x + unit.width, `at ${width}px`).toBeLessThan(card.x + card.width);
    }
  });

  test("the asset tabs move focus and selection together", async () => {
    await start();
    await open("/dashboard");
    const tokens = popup.getByRole("tab", { name: "Tokens" });
    await tokens.focus();
    for (const [key, name] of [["ArrowRight", "Collectibles"], ["ArrowRight", "Tokens"], ["End", "Collectibles"], ["Home", "Tokens"]]) {
      await popup.keyboard.press(key);
      await expect(popup.getByRole("tab", { name, selected: true })).toBeFocused();
      await expect(popup.getByRole("tabpanel", { name })).toBeVisible();
    }
  });

  test("the empty wallet shortcut opens Receive for the current network", async () => {
    await start("light", {});
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await open("/dashboard");
    const receive = popup.getByRole("button", { name: /Add funds to get started.*test ARCH/ });
    await expect(receive).toBeVisible();
    await expect(popup.locator(".wallet-signer")).toHaveText("Seed");
    await shot(popup, "home-empty");
    await receive.click();
    await expect(popup.locator(".back-bar-title")).toHaveText("Receive");
  });

  test("Receive keeps the address, network and copy feedback tied to the selected tab", async () => {
    await start();
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await open("/receive");
    await popup.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: async (text: string) => { document.body.dataset.copied = text; },
      });
    });
    const copy = popup.locator(".receive-copy-full");
    const address = popup.locator(".receive-address-text");
    await expect(popup.locator(".receive-owner")).toContainText(ACCOUNT.label);
    await expect(address).toHaveText(ACCOUNT.archAddress);
    await copy.click();
    await expect(copy).toHaveText("Copied");
    await expect(popup.locator("body")).toHaveAttribute("data-copied", ACCOUNT.archAddress);

    await popup.getByRole("tab", { name: "Arch" }).press("ArrowRight");
    await expect(popup.getByRole("tab", { name: "Bitcoin", selected: true })).toBeFocused();
    await expect(copy).toHaveText("Copy address");
    await expect(address).toHaveText(ACCOUNT.btcAddress);
    await expect(popup.locator(".receive-accepts")).toContainText("Bitcoin Testnet4");
    for (const [width, height] of [[400, 600], [320, 530]]) {
      await popup.setViewportSize({ width, height });
      await expect(popup.locator(".receive-qr-frame")).toBeInViewport({ ratio: 1 });
      await expect(copy).toBeInViewport({ ratio: 1 });
      await shot(popup, `receive-bitcoin-${width}`);
    }
    await copy.click();
    await expect(popup.locator("body")).toHaveAttribute("data-copied", ACCOUNT.btcAddress);
  });

  test("copying the Dashboard balance yields only the formatted value", async () => {
    await start();
    await open("/dashboard");
    const balance = popup.locator(".balance-hero .rolling-number").first();
    await expect(balance).toBeVisible();
    const value = (await balance.getAttribute("data-rolling-value"))!;

    const box = (await balance.boundingBox())!;
    await popup.mouse.move(box.x - 6, box.y + box.height / 2);
    await popup.mouse.down();
    await popup.mouse.move(box.x + box.width + 6, box.y + box.height / 2, { steps: 8 });
    await popup.mouse.up();
    const selected = await popup.evaluate(() => window.getSelection()!.toString());
    expect(selected.trim()).toBe(`${value} ARCH`);
  });

  test("Testnet4 is named in the header on tabs and by the ribbon on other screens", async () => {
    await start();
    const ribbon = () =>
      popup.locator(".app-container").evaluate((el) => {
        const s = getComputedStyle(el, "::before");
        const px = [s.top, s.height, s.paddingTop, s.paddingBottom].map(parseFloat);
        return { content: s.content, bottom: px.reduce((a, b) => a + b, 0) };
      });
    for (const width of [320, 360, 400]) {
      await popup.setViewportSize({ width, height: 600 });
      await open("/dashboard");
      await expect(popup.locator(".header-lock-btn")).toBeInViewport({ ratio: 1 });
      await expect(popup.locator(".header-controls").getByText("Testnet")).toBeVisible();
      expect((await ribbon()).content, `at ${width}px`).toBe("none");
      if (width === 400) await shot(popup, "l6-testnet4-header-400x600");

      await open("/receive");
      await expect(popup.locator(".app-header")).toBeHidden();
      const { content, bottom } = await ribbon();
      expect(content, `at ${width}px`).toBe('"TESTNET"');
      const title = (await popup.locator(".back-bar-title").boundingBox())!;
      const button = (await popup.locator(".back-link").boundingBox())!;
      expect(button.x + button.width, `at ${width}px`).toBeLessThan(width / 2);
      expect(title.y + title.height, `at ${width}px`).toBeGreaterThan(bottom);
    }
  });

  test("the sticky Back bar hides what scrolls under it on the aUSD address page", async () => {
    await start();
    await installAusdMock(context);
    await open("/prime/fund?asset=ausd", { ...walletState(), network: "mainnet" });
    await popup.getByRole("button", { name: "Sign in and show address" }).click();
    await expect(popup.getByTestId("prime-fund-ausd-address")).toBeVisible();

    const body = popup.locator(".app-body");
    expect(await body.evaluate((el) => (el.scrollTop = 140))).toBeGreaterThan(60);
    const bar = popup.locator(".back-bar");
    expect((await bar.boundingBox())!.y).toBeCloseTo((await body.boundingBox())!.y, 0);
    const paint = await bar.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const covered = [1, height / 2, height - 2].every((dy) =>
        [4, width / 2, width - 4].every((dx) => el.contains(document.elementFromPoint(left + dx, top + dy))),
      );
      return { covered, background: getComputedStyle(el).backgroundColor };
    });
    expect(paint.covered).toBe(true);
    expect(paint.background).toMatch(/^rgb\(/);
    await shot(popup, "l4-scrolled-back-bar");
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`text contrast meets AA in ${scheme} mode`, async () => {
      await start(scheme);
      // Entrance fades would otherwise be measured part way through.
      await popup.emulateMedia({ reducedMotion: "reduce" });
      const state = { ...walletState(), network: "mainnet" };
      const ratios: Record<string, number> = {};

      await open("/dashboard", state);
      ratios["balance label"] = await contrast(popup.locator(".balance-label"));
      ratios["active navigation"] = await contrast(popup.locator(".app-nav .active"));
      ratios["signer badge"] = await contrast(popup.locator(".account-switcher-btn .wallet-signer"));
      ratios["ticker"] = await contrast(popup.locator(".holdings .asset-sub").first());
      ratios["wallet initial"] = await contrast(popup.locator(".wallet-avatar").first());

      await popup.goto(`${baseUrl}#/settings/wallets`);
      const recoveryBadge = popup.locator('.settings-wallet .signer-badge[data-kind="seed"]').first();
      await expect(recoveryBadge).toHaveAttribute("title", "Recovery phrase");
      ratios["Recovery phrase badge"] = await contrast(recoveryBadge);

      // Neither the fake indexer nor the bridge yields a history row or a MAX
      // button, so both are rendered from their classes.
      await popup.goto(`${baseUrl}#/prime/fund`);
      await popup.evaluate(() => {
        const probe = document.createElement("div");
        probe.className = "card";
        probe.innerHTML =
          '<div class="tx-row"><span class="tx-time">Dec 21, 05:40 PM</span></div>' +
          '<div class="form-field-input"><button type="button" class="form-field-action">MAX</button></div>';
        document.querySelector(".app-body")!.prepend(probe);
      });
      ratios["tx time"] = await contrast(popup.locator(".tx-time"));
      const max = popup.getByRole("button", { name: "MAX" });
      ratios["MAX"] = await contrast(max);
      await max.hover();
      await popup.waitForTimeout(250);
      ratios["MAX hover"] = await contrast(max);
      console.log(scheme, Object.entries(ratios).map(([name, r]) => `${name} ${r.toFixed(2)}`).join(", "));

      for (const [name, ratio] of Object.entries(ratios)) {
        expect.soft(ratio, `${name} ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  /** WCAG ratio of the element's text against everything painted behind it, composited by the browser. */
  function contrast(locator: Locator): Promise<number> {
    return locator.evaluate((element) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const paint = (color: string, alpha = 1) => {
        canvas.globalAlpha = alpha;
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      };
      const luminance = () => {
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const chain: Element[] = [];
      for (let el: Element | null = element; el; el = el.parentElement) chain.unshift(el);
      paint("#ffffff");
      let opacity = 1;
      for (const el of chain) {
        const style = getComputedStyle(el);
        opacity *= Number(style.opacity);
        paint(style.backgroundColor, opacity);
      }
      const background = luminance();
      paint(getComputedStyle(element).color, opacity);
      const foreground = luminance();
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
  }
});

/** Answers the aUSD bridge inside the service worker, which routes on the page's context can't reach. */
async function installAusdMock(context: BrowserContext): Promise<void> {
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => {
    const original = globalThis.fetch.bind(globalThis);
    const programId = "d14535a471647c7246c9ff0d79097ebef3f914b9dce2bf6cee428893b2b5c98b";
    const mint = "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4";
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://app.arch.network/api/")) return original(input, init);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      if (url.endsWith("/ausd-bridge/config")) {
        return json({
          arch: { network: "mainnet", program_id: programId },
          receipt_assets: [{ mint, decimals: 6, destinations: ["wallet", "perps", "lend"] }],
          pauses: { deposits_paused: false, withdrawals_paused: false },
          routes: [
            {
              route_id: 2,
              receipt_mint: mint,
              source_asset: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              source_decimals: 6,
              minimum_deposit: "1000000",
              minimum_withdrawal: "1000000",
              withdrawal_fee: "0",
            },
          ],
        });
      }
      if (url.endsWith("/auth/challenges")) {
        const issued = Math.floor(Date.now() / 1000);
        const { arch_pubkey: publicKeyHex } = JSON.parse(String(init?.body));
        const message = [
          "aUSD Bridge Authentication",
          "Version: 1",
          "Audience: ausd-user-api",
          "Network: mainnet",
          `Program ID: ${programId}`,
          `Arch Public Key: ${publicKeyHex}`,
          `Nonce: ${"ab".repeat(32)}`,
          `Issued At: ${issued}`,
          `Expires At: ${issued + 300}`,
        ].join("\n");
        return json({ message, challenge_token: "challenge" });
      }
      if (url.endsWith("/auth/sessions")) {
        return json({ token_type: "Bearer", access_token: "session", expires_at: new Date(Date.now() + 3_600_000) });
      }
      if (url.endsWith("/deposit/2")) {
        return json({ route_id: 2, destination: "wallet", address: "12".repeat(20) });
      }
      return json({ items: [] });
    };
  });
}
