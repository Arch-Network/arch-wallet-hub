/** Layout and legibility that only a real browser can check: what is on screen, what overlaps, what copies. */
import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { approvalFor, ARCH_RECIPIENT, call, HOLDINGS, walletState, type SitePermissions } from "./dapp-fixtures";
import { FakeHub } from "./fake-hub";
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

  async function start(colorScheme: "light" | "dark" = "light") {
    context = await launchExtension(colorScheme);
    await new FakeHub(HOLDINGS).install(context);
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
      ratios["signer badge"] = await contrast(popup.locator(".account-switcher-btn .wallet-signer"));
      ratios["ticker"] = await contrast(popup.locator(".holdings .asset-sub").first());
      ratios["wallet initial"] = await contrast(popup.locator(".wallet-avatar").first());

      await popup.goto(`${baseUrl}#/settings/wallets`);
      const recoveryBadge = popup.getByText(/^Recovery phrase$/).first();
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
