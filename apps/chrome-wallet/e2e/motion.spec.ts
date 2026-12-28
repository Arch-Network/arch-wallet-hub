/**
 * What moves, and what must not: decorative motion runs on Home and the
 * wallet chrome, never beside a recovery phrase or a key export, and
 * never for people who ask for reduced motion.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, extensionId, launchExtension, writeKeystore } from "./harness";
import { PENDING_REQUEST_KEY_PREFIX } from "../src/messaging/pending-requests";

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
const STATE = {
  schemaVersion: 5,
  initialized: true,
  locked: false,
  network: "testnet4",
  activeAccountId: "seed-account",
  accounts: [ACCOUNT],
  localSeeds: {
    "seed-account": "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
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
/** Key export is offered to passkey and email wallets only. */
const EMAIL_STATE = {
  ...STATE,
  accounts: [
    { ...ACCOUNT, kind: "turnkey", authMethod: "email", turnkeyResourceId: "e2e-resource", organizationId: "e2e-org" },
  ],
  localSeeds: {},
};

test.describe("Motion", () => {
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
    await popup.addInitScript(recordMotion);
  });

  test.afterEach(async () => {
    await context.close();
  });

  /** Everything that moved since the last call, up to 400ms from now. */
  async function takeMotion(): Promise<string[]> {
    return popup.evaluate(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const seen = [...(window as any).__motion];
      (window as any).__motion.clear();
      return seen;
    });
  }

  /** View transitions invoked since the last call. */
  async function takeViewTransitions(): Promise<Array<{ vt: string | null; hash: string }>> {
    return popup.evaluate(() => {
      const seen = [...((window as any).__viewTransitions ?? [])];
      if ((window as any).__viewTransitions) (window as any).__viewTransitions.length = 0;
      return seen;
    });
  }

  async function openWallet(route: string, { unlocked = true, state = STATE as object } = {}): Promise<void> {
    await popup.goto(`${baseUrl}#${route}`);
    await writeKeystore(popup, state, unlocked);
    await popup.reload();
  }

  test("Home rises in and screens settle", async () => {
    await openWallet("/dashboard");
    await expect(popup.locator(".action-btn")).toHaveCount(4);
    expect(await takeMotion()).toContain("rise-in");

    await popup.locator(".app-nav").getByRole("button", { name: "Settings" }).click();
    await expect(popup.locator(".segmented").first()).toBeVisible();
    expect(await takeMotion()).toContain("animate() on .app-body");
  });

  test("recovery phrase and key export screens hold still", async () => {
    await popup.goto(baseUrl);
    await expect(popup.locator(".signal-field-canvas")).toHaveCount(1);
    await popup.locator(".onboarding-choice-card-title", { hasText: "Create a new wallet" }).click();
    await expect(popup.locator(".signal-field-canvas")).toHaveCount(1);
    await popup.waitForTimeout(1_000);
    await takeMotion();
    await popup.getByText("Recovery phrase (12 words)").click();
    await expect(popup.getByRole("group", { name: "Recovery phrase" })).toBeVisible();
    await expect(popup.locator(".signal-field-canvas")).toHaveCount(0);
    await popup.getByRole("button", { name: "Import existing" }).click();
    await popup.getByRole("button", { name: "Create new phrase" }).click();
    await popup.getByRole("button", { name: "Copy phrase" }).click();
    expect(await takeMotion()).toEqual([]);

    await openWallet("/settings/security");
    await popup.getByRole("button", { name: "Show recovery phrase" }).click();
    await takeMotion();
    await popup.locator("#show-phrase-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect(popup.getByRole("group", { name: "Recovery phrase" })).toBeVisible();
    expect(await takeMotion()).toEqual([]);

    await openWallet("/export?material=seed", { state: EMAIL_STATE });
    await popup.getByRole("checkbox").check();
    expect(await takeMotion()).toEqual([]);
    expect(await takeViewTransitions()).toEqual([]);

    // Blind-sign approval stays completely still with zero view transitions.
    await openWallet("/dashboard", {
      state: {
        ...STATE,
        connectedSites: {
          "https://dex.example.com": {
            origin: "https://dex.example.com",
            connectedAt: 0,
            accountId: ACCOUNT.id,
          },
        },
      },
    });
    await popup.evaluate(
      ({ key, request }) => chrome.storage.session.set({ [key]: request }),
      {
        key: `${PENDING_REQUEST_KEY_PREFIX}blind-motion`,
        request: {
          id: "blind-motion",
          origin: "https://dex.example.com",
          createdAt: Date.now(),
          type: "SIGN_ARCH_MESSAGE_HASH",
          payload: { messageHashHex: "5f".repeat(32) },
        },
      },
    );
    await popup.goto("about:blank");
    await popup.goto(`${baseUrl}#/approve/blind-motion`);
    await expect(popup.locator(".approve-shell")).toBeVisible();
    await expect(popup.getByRole("group", { name: "Blind signing warning" })).toBeVisible();
    await takeMotion();
    await takeViewTransitions();
    await popup.getByRole("checkbox").check();
    expect(await takeMotion()).toEqual([]);
    expect(await takeViewTransitions()).toEqual([]);
  });

  test("reduced motion stills every screen", async () => {
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await openWallet("/dashboard", { unlocked: false });
    await expect(popup.getByRole("img", { name: "Arch" })).toHaveCSS("opacity", "1");
    await expect(popup.locator(".arch-hero-pixels")).toHaveCSS("opacity", "0");
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();
    expect(await takeViewTransitions()).toEqual([]);

    await popup.locator(".action-btn", { hasText: "Receive" }).hover();
    await popup.locator(".action-btn", { hasText: "Receive" }).click();
    await popup.getByRole("tab", { name: "Arch" }).click();
    await popup.getByRole("button", { name: "Copy address" }).click();
    await popup.getByRole("button", { name: "Back" }).click();
    await popup.locator(".app-nav").getByRole("button", { name: "Settings" }).click();
    await expect(popup.locator(".segmented").first()).toBeVisible();
    expect(await takeMotion()).toEqual([]);
    expect(await takeViewTransitions()).toEqual([]);
  });

  test("unlock triggers the arch-brand-mark view transition", async () => {
    await openWallet("/dashboard", { unlocked: false });
    await takeViewTransitions();
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();
    const transitions = await takeViewTransitions();
    expect(transitions.some((t) => t.vt === "unlock")).toBe(true);
  });

  test("history uses SegmentedControl with sliding indicator and theme-native SVG empty state", async () => {
    await context.route(`${HUB_URL}/v1/indexer/**`, async (route) => {
      const url = route.request().url();
      if (url.includes("/txs")) {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
      }
      if (url.includes("/tokens")) {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tokens: [] }) });
      }
      if (url.includes("/transactions")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ transactions: [] }),
        });
      }
      if (url.includes("/inscriptions")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ inscriptions: [] }),
        });
      }
      if (url.includes("/runes")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ balances: [], transactions: [] }),
        });
      }
      return route.fallback();
    });

    await openWallet("/history");
    const filter = popup.locator(".segmented.history-filter");
    await expect(filter).toBeVisible();
    await expect(filter).toHaveAttribute("aria-label", "Filter activity by chain");
    await expect(filter.locator("button")).toHaveCount(3);
    await expect(popup.locator(".empty-state-art.activity-art svg").first()).toBeVisible();
    await expect(popup.locator('img[src*="activity.webp"]')).toHaveCount(0);

    await takeMotion();
    await filter.getByRole("button", { name: /Arch/ }).click();
    await expect(filter.getByRole("button", { name: /Arch/ })).toHaveAttribute("aria-pressed", "true");
    const motion = await takeMotion();
    expect(motion).toContain("left on ::before");
  });

  test("RollingNumber renders accessible figures and Swap flip uses view transition", async () => {
    await openWallet("/dashboard");
    const heroRolling = popup.locator(".balance-amount .rolling-number");
    await expect(heroRolling).toBeVisible();
    await expect(heroRolling.locator(".sr-only")).toContainText("ARCH");
    await expect(heroRolling.locator(".rolling-number-reels")).toHaveAttribute("aria-hidden", "true");
    expect(await heroRolling.locator(".rolling-digit-track").count()).toBeGreaterThan(0);

    await popup.goto(`${baseUrl}#/swap`);
    const swapRolling = popup.locator(".swap-card-output .rolling-number");
    await expect(swapRolling).toBeVisible();
    await expect(swapRolling.locator(".sr-only")).toContainText("0");
    await expect(swapRolling.locator(".rolling-number-reels")).toHaveAttribute("aria-hidden", "true");

    await takeViewTransitions();
    await popup.getByRole("button", { name: "Flip swap direction" }).click();
    const transitions = await takeViewTransitions();
    expect(transitions.some((t) => t.vt === "swap-flip")).toBe(true);
  });

  test("unlock shows the signal field and shakes the vault card on wrong password", async () => {
    await openWallet("/dashboard", { unlocked: false });
    await expect(popup.locator(".unlock .signal-field-canvas")).toHaveCount(1);
    await expect(popup.locator(".unlock-vault-card")).toBeVisible();
    await expect(popup.locator(".unlock-logo-ring")).toHaveCount(1);
    await takeMotion();

    await popup.locator("#unlock-password").fill("wrong-password-123");
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator("#unlock-error")).toContainText("That password didn't match. Check it and try again.");
    await expect(popup.locator("#unlock-password")).toHaveValue("wrong-password-123");
    await expect(popup.locator(".unlock-vault-card")).toHaveClass(/has-error/);
    const motion = await takeMotion();
    expect(motion).toContain("unlock-vault-shake");
  });
});

/** Runs in the page: notes each animation and each transition that moves or fades something. */
function recordMotion(): void {
  const seen = new Set<string>();
  (window as any).__motion = seen;
  const vtCalls: Array<{ vt: string | null; hash: string }> = [];
  (window as any).__viewTransitions = vtCalls;
  const nativeStartVt = (document as any).startViewTransition;
  if (typeof nativeStartVt === "function") {
    (document as any).startViewTransition = function (cb: () => void | Promise<void>) {
      vtCalls.push({
        vt: document.documentElement.dataset.vt ?? null,
        hash: window.location.hash,
      });
      return nativeStartVt.call(this, cb);
    };
  }
  // Spinners and the header's "checking the network" dot report work in progress.
  const busy = new Set(["spin", "pulse-pending"]);
  const moving = /^(top|left|width|height|opacity|transform)$/;
  const sample = () => {
    for (const animation of document.getAnimations()) {
      // Tied to the scroll position: it moves only as far as the user scrolls.
      if (animation.timeline !== document.timeline) continue;
      const effect = animation.effect as KeyframeEffect;
      if (animation instanceof CSSAnimation) {
        if (!busy.has(animation.animationName)) seen.add(animation.animationName);
      } else if (animation instanceof CSSTransition) {
        if (moving.test(animation.transitionProperty)) {
          seen.add(`${animation.transitionProperty} on ${effect.pseudoElement ?? effect.target?.className}`);
        }
      } else {
        seen.add(`animate() on .${effect.target?.classList[0]}`);
      }
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}
