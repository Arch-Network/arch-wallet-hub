/**
 * What moves, and what must not: decorative motion runs on Home and the
 * wallet chrome, never beside a recovery phrase or a key export, and
 * never for people who ask for reduced motion.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, extensionId, launchExtension, writeKeystore } from "./harness";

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

  async function openWallet(route: string, { unlocked = true, state = STATE as object } = {}): Promise<void> {
    await popup.goto(`${baseUrl}#${route}`);
    await writeKeystore(popup, state, unlocked);
    await popup.reload();
  }

  test("the active indicator travels and screens settle", async () => {
    await openWallet("/dashboard");
    await expect(popup.locator(".action-btn")).toHaveCount(3);
    expect(await takeMotion()).toContain("rise-in");

    await popup.locator(".app-nav").getByRole("button", { name: "Settings" }).click();
    await expect(popup.locator(".segmented").first()).toBeVisible();
    const motion = await takeMotion();
    expect(motion).toContain("left on ::before");
    expect(motion).toContain("animate() on .app-body");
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

    await openWallet("/settings");
    await popup.getByRole("button", { name: "Show recovery phrase" }).click();
    await takeMotion();
    await popup.locator("#show-phrase-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Show phrase" }).click();
    await expect(popup.getByRole("group", { name: "Recovery phrase" })).toBeVisible();
    expect(await takeMotion()).toEqual([]);

    await openWallet("/export?material=seed", { state: EMAIL_STATE });
    await popup.getByRole("checkbox").check();
    expect(await takeMotion()).toEqual([]);
  });

  test("reduced motion stills every screen", async () => {
    await popup.emulateMedia({ reducedMotion: "reduce" });
    await openWallet("/dashboard", { unlocked: false });
    await expect(popup.getByRole("img", { name: "Arch" })).toHaveCSS("opacity", "1");
    await expect(popup.locator(".arch-hero-pixels")).toHaveCSS("opacity", "0");
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();

    await popup.locator(".action-btn", { hasText: "Receive" }).hover();
    await popup.locator(".action-btn", { hasText: "Receive" }).click();
    await popup.getByRole("tab", { name: "Arch" }).click();
    await popup.getByRole("button", { name: "Copy address" }).click();
    await popup.locator(".app-nav").getByRole("button", { name: "Settings" }).click();
    await expect(popup.locator(".segmented").first()).toBeVisible();
    expect(await takeMotion()).toEqual([]);
  });

  test("unlock shows the signal field and shakes the vault card on wrong password", async () => {
    await openWallet("/dashboard", { unlocked: false });
    await expect(popup.locator(".unlock .signal-field-canvas")).toHaveCount(1);
    await expect(popup.locator(".unlock-vault-card")).toBeVisible();
    await expect(popup.locator(".unlock-logo-ring")).toHaveCount(1);
    await takeMotion();

    await popup.locator("#unlock-password").fill("wrong-password-123");
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator("#unlock-error")).toContainText("Incorrect password");
    await expect(popup.locator(".unlock-vault-card")).toHaveClass(/has-error/);
    const motion = await takeMotion();
    expect(motion).toContain("unlock-vault-shake");
  });
});

/** Runs in the page: notes each animation and each transition that moves or fades something. */
function recordMotion(): void {
  const seen = new Set<string>();
  (window as any).__motion = seen;
  // Spinners and the header's "checking the network" dot report work in progress.
  const busy = new Set(["spin", "pulse-pending"]);
  const moving = /^(top|left|width|height|opacity|transform)$/;
  const sample = () => {
    for (const animation of document.getAnimations()) {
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
