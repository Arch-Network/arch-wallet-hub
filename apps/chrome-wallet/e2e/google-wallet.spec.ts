/**
 * "Continue with Google" in the built extension: add the wallet, lock and
 * unlock it, then send Bitcoin. Chrome's identity API, Google, the Hub and
 * Turnkey are all faked; no Google account is involved.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";

import { FakeHub, HUB_URL } from "./fake-hub";
import { EXTENSION_DIR, PASSWORD, extensionId, launchExtension, writeKeystore } from "./harness";

const GOOGLE_TOKEN = "e2e-header.e2e-google-payload.e2e-signature";
const WALLET = {
  defaultAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  defaultPublicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
};
const RECIPIENT = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";

const LINKED_WALLET = {
  id: "linked-account",
  label: "Xverse Wallet",
  btcAddress: RECIPIENT,
  publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
  archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
  kind: "external",
  authMethod: "external",
  externalProvider: "xverse",
  turnkeyResourceId: "",
  organizationId: "",
  createdAt: 0,
};

type GoogleAnswer = "token" | "closed";

test.describe("Google wallets", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let baseUrl: string;
  let signIns: Array<{ provider: string; oidcToken: string; publicKey: string }>;
  let googleRequests: URL[];
  let turnkeyStamps: Array<{ publicKey: string; organizationId: string }>;

  test.beforeEach(async () => {
    signIns = [];
    googleRequests = [];
    turnkeyStamps = [];
    context = await launchExtension();
    baseUrl = `chrome-extension://${await extensionId(context)}/popup.html`;
    await new FakeHub({ [WALLET.defaultAddress]: 100_000 }).install(context);
    await context.route(`${HUB_URL}/v1/auth/oauth`, async (route) => {
      signIns.push(route.request().postDataJSON());
      await route.fulfill({
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({
          created: signIns.length === 1,
          externalUserId: "usr_e2e",
          userId: "u",
          email: "ada@example.com",
          emailVerified: true,
          resourceId: "google-resource",
          organizationId: "google-org",
          rootUserId: "root",
          walletId: "w",
          ...WALLET,
          sessionToken: "whs_v1_e2e",
          sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          idToken: "e2e-arch-id-token",
          idTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        }),
      });
    });
    // Turnkey refuses: enough to see which key asked, for which wallet.
    await context.route("https://api.turnkey.com/**", async (route) => {
      const stamp = JSON.parse(Buffer.from(route.request().headers()["x-stamp"], "base64url").toString());
      turnkeyStamps.push({ publicKey: stamp.publicKey, organizationId: route.request().postDataJSON().organizationId });
      await route.fulfill({
        status: 403,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ code: 7, message: "e2e: signature declined", details: [] }),
      });
    });
    popup = await context.newPage();
    await popup.exposeFunction("e2eGoogleRequest", (url: string) => void googleRequests.push(new URL(url)));
  });

  test.afterEach(async () => {
    await context.close();
  });

  /** Replace the window Chrome would open. Set again after every page load. */
  async function answerGoogleWith(answer: GoogleAnswer): Promise<void> {
    await popup.evaluate(
      ({ answer, token }) => {
        (chrome.identity as any).launchWebAuthFlow = async ({ url }: { url: string }) => {
          await (window as any).e2eGoogleRequest(url);
          if (answer === "closed") throw new Error("The user did not approve access.");
          const state = new URL(url).searchParams.get("state");
          return `${chrome.identity.getRedirectURL()}#state=${state}&id_token=${token}`;
        };
      },
      { answer, token: GOOGLE_TOKEN },
    );
  }

  async function start(): Promise<void> {
    await popup.goto(`${baseUrl}#/dashboard`);
    await writeKeystore(
      popup,
      {
        schemaVersion: 6,
        initialized: true,
        locked: false,
        network: "testnet4",
        activeAccountId: LINKED_WALLET.id,
        accounts: [LINKED_WALLET],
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
      },
      true,
    );
    await popup.reload();
    await expect(popup.locator(".app-container")).toBeVisible();
    await popup.goto(`${baseUrl}#/add-wallet`);
  }

  async function sendBtc(): Promise<void> {
    // The form of an unfinished send comes back otherwise.
    await popup.evaluate(() => chrome.storage.session.remove("arch_wallet_send_form_session_btc"));
    await popup.goto(`${baseUrl}#/send`);
    await popup.getByRole("button", { name: /bitcoin/i }).click();
    await popup.getByPlaceholder(/^tb1p…$/).fill(RECIPIENT);
    await popup.getByPlaceholder("0.00").fill("0.0005");
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.getByRole("heading", { name: "Review" })).toBeVisible();
    await popup.locator("button.btn-primary").last().click();
  }

  const continueWithGoogle = () => popup.getByRole("button", { name: "Continue with Google" });

  test("adds the wallet, and signs in with Google again once it was locked", async () => {
    await start();
    await popup.locator(".onboarding-choice-card-title", { hasText: "Continue with Google" }).click();

    await answerGoogleWith("closed");
    await continueWithGoogle().click();
    await expect(popup.getByText("The Google window closed before you finished.")).toBeVisible();
    expect(signIns).toEqual([]);

    await answerGoogleWith("token");
    await continueWithGoogle().click();
    await popup.waitForURL(/#\/dashboard$/);
    await expect(popup.locator(".signer-badge").first()).toHaveText("Google");
    expect(signIns).toHaveLength(1);
    const request = googleRequests.at(-1)!;
    expect(request.searchParams.get("nonce")).toBe(createHash("sha256").update(signIns[0].publicKey).digest("hex"));
    expect(request.searchParams.get("redirect_uri")).toBe(`https://${new URL(baseUrl).host}.chromiumapp.org/`);

    // The sign-in that added the wallet already opened its signing session.
    await sendBtc();
    await expect.poll(() => turnkeyStamps).toContainEqual({ publicKey: signIns[0].publicKey, organizationId: "google-org" });

    await popup.goto(`${baseUrl}#/dashboard`);
    await popup.locator(".header-lock-btn").click();
    await popup.locator("#unlock-password").fill(PASSWORD);
    await popup.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.locator(".app-container")).toBeVisible();

    turnkeyStamps.length = 0;
    await sendBtc();
    await expect(popup.getByRole("heading", { name: "Continue with Google" })).toBeVisible();
    expect(turnkeyStamps).toEqual([]);
    await answerGoogleWith("token");
    await continueWithGoogle().click();
    await expect.poll(() => turnkeyStamps.length).toBeGreaterThan(0);
    expect(turnkeyStamps[0]).toEqual({ publicKey: signIns[1].publicKey, organizationId: "google-org" });
    expect(signIns[1].publicKey).not.toBe(signIns[0].publicKey);
    expect(googleRequests.at(-1)!.searchParams.get("login_hint")).toBe("ada@example.com");

    const stored = await popup.evaluate(async () =>
      JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null).catch(() => null)]),
    );
    expect(stored).not.toContain("e2e-google-payload");
    expect(stored).not.toContain("e2e-arch-id-token");
  });
});
