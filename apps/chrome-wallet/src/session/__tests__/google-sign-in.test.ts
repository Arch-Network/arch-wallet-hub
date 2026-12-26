/**
 * Signing in with Google, with Chrome's identity API and the Hub faked:
 * what is sent, what is stored, when this device's signing key changes,
 * and what the person reads when it doesn't work.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletHubError, WalletHubTimeoutError } from "@arch-network/wallet-hub-sdk";

const TOKEN = "google-header.google-payload.google-signature";
const REDIRECT = "https://gkkpjeinjoglmlngnjaehlkkepehjkei.chromiumapp.org/";

const h = vi.hoisted(() => ({
  hub: vi.fn(),
  unlocked: vi.fn(async () => ({})),
  install: vi.fn(async (_keyPair: unknown) => "stamper"),
  open: vi.fn(async (_args: unknown) => {}),
  release: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  writeToken: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock("../../utils/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/sdk")>()),
  createStandaloneHubClient: async () => ({ client: { signInWithOAuth: h.hub }, state: null }),
}));
vi.mock("../../state/wallet-store", () => ({ walletStore: { requireUnlockedState: h.unlocked } }));
vi.mock("../../utils/hub-session-store", () => ({ writeHubToken: h.writeToken, readHubToken: vi.fn() }));
vi.mock("../bootstrap-email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../bootstrap-email")>()),
  installEmailSessionKey: h.install,
}));
vi.mock("../SessionManager", () => ({ sessionManager: { releaseForKeyRotation: h.release, close: h.close } }));
vi.mock("../wallet-sessions", () => ({ walletSessions: { openEmailSession: h.open } }));

const { describeGoogleFailure, googleAccount, openGoogleSession, signInWithGoogle } = await import("../google-sign-in");
const { oauthNonce } = await import("../google-oidc");

const HUB_ANSWER = {
  created: true,
  externalUserId: "usr_1",
  userId: "u1",
  email: "ada@example.com",
  emailVerified: true,
  resourceId: "res-1",
  organizationId: "org-1",
  rootUserId: "root-1",
  walletId: "w1",
  defaultAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  defaultPublicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  sessionToken: "whs_v1_token",
  sessionExpiresAt: "2030-01-01T00:00:00.000Z",
  idToken: "arch-id-token",
  idTokenExpiresAt: "2030-01-01T00:00:00.000Z",
};

const launch = vi.fn();
const googleSaysYes = async ({ url }: { url: string }) =>
  `${REDIRECT}#state=${new URL(url).searchParams.get("state")}&id_token=${TOKEN}`;

const hubError = (status: number, body: Record<string, unknown>) =>
  new WalletHubError(`WalletHub error ${status} X: ${JSON.stringify(body)}`, status, "req-1", body.code as string | undefined);

beforeEach(() => {
  vi.clearAllMocks();
  launch.mockImplementation(googleSaysYes);
  h.hub.mockResolvedValue(HUB_ANSWER);
  vi.stubGlobal("chrome", { identity: { getRedirectURL: () => REDIRECT, launchWebAuthFlow: launch } });
});
afterEach(() => vi.unstubAllGlobals());

describe("signInWithGoogle", () => {
  it("sends the Hub the token and the key it is bound to", async () => {
    const { wallet, keyPair } = await signInWithGoogle();

    const body = h.hub.mock.calls[0]![0];
    expect(body).toEqual({ provider: "google", oidcToken: TOKEN, publicKey: expect.stringMatching(/^0[23][0-9a-f]{64}$/) });
    const request = new URL(launch.mock.calls[0]![0].url);
    expect(request.searchParams.get("nonce")).toBe(await oauthNonce(body.publicKey));
    expect(keyPair.privateKey.extractable).toBe(false);
    expect(wallet).not.toHaveProperty("idToken");
    // Nothing on this device has changed yet.
    expect(h.release).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
  });

  it("never logs or stores Google's token", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const signedIn = await signInWithGoogle();
    const account = googleAccount(signedIn.wallet, "");
    await openGoogleSession(account, signedIn);
    const seen = JSON.stringify([account, signedIn, h.writeToken.mock.calls, logs.map((l) => l.mock.calls)]);
    expect(seen).not.toContain(TOKEN);
    expect(seen).not.toContain("arch-id-token");
    logs.forEach((l) => l.mockRestore());
  });

  it("does not reach the Hub, which could create a wallet, once cancelled", async () => {
    await expect(signInWithGoogle({ onGoogleAnswer: () => false })).rejects.toMatchObject({ reason: "closed" });
    expect(h.hub).not.toHaveBeenCalled();
  });

  it("leaves the current session alone when the window is closed", async () => {
    launch.mockRejectedValue(new Error("The user did not approve access."));
    await expect(signInWithGoogle()).rejects.toMatchObject({ reason: "closed" });
    expect(h.release).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });

  it("refuses an answer that names no wallet", async () => {
    h.hub.mockResolvedValue({ ...HUB_ANSWER, defaultPublicKeyHex: null });
    const err = await signInWithGoogle().catch((e: unknown) => e);
    expect(describeGoogleFailure(err).message).toContain("Nothing was saved");
  });
});

describe("googleAccount", () => {
  it("is an email wallet opened by Google, owned by the Hub user Google sign-in gave", async () => {
    const { wallet } = await signInWithGoogle();
    expect(googleAccount(wallet, " Savings ")).toMatchObject({
      id: "res-1",
      label: "Savings",
      kind: "turnkey",
      authMethod: "email",
      signInProvider: "google",
      hubUserId: "usr_1",
      organizationId: "org-1",
      recoveryEmail: "ada@example.com",
    });
    expect(googleAccount(wallet, "").label).toBe("Google Wallet");
  });
});

describe("openGoogleSession", () => {
  it("keeps the Hub session and signs with the key Turnkey registered", async () => {
    const signedIn = await signInWithGoogle();
    const account = googleAccount(signedIn.wallet, "");
    await openGoogleSession(account, signedIn);
    expect(h.writeToken).toHaveBeenCalledWith("usr_1", "res-1", "whs_v1_token", Date.parse(HUB_ANSWER.sessionExpiresAt));
    expect(h.install).toHaveBeenCalledWith(signedIn.keyPair);
    expect(h.open).toHaveBeenCalledWith({ stamper: "stamper", account });
  });

  it("refuses another Google account's wallet before touching the session", async () => {
    const signedIn = await signInWithGoogle();
    const account = { ...googleAccount(signedIn.wallet, ""), organizationId: "org-other" };
    const err = await openGoogleSession(account, signedIn).catch((e: unknown) => e);
    expect(describeGoogleFailure(err).message).toContain("different wallet");
    expect(h.release).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
    expect(h.writeToken).not.toHaveBeenCalled();
  });

  it("installs no key when the wallet locked while Google was open", async () => {
    const signedIn = await signInWithGoogle();
    h.unlocked.mockRejectedValueOnce(new Error("Wallet is locked"));
    await expect(openGoogleSession(googleAccount(signedIn.wallet, ""), signedIn)).rejects.toThrow("locked");
    expect(h.install).not.toHaveBeenCalled();
  });

  it("deletes the key when the session can't be opened with it", async () => {
    const signedIn = await signInWithGoogle();
    h.open.mockRejectedValueOnce(new Error("Wallet is locked"));
    await expect(openGoogleSession(googleAccount(signedIn.wallet, ""), signedIn)).rejects.toThrow("locked");
    expect(h.close).toHaveBeenCalledTimes(1);
  });
});

describe("describeGoogleFailure", () => {
  it("sends the owner of an email wallet to the email code", () => {
    const failure = describeGoogleFailure(
      hubError(409, { code: "identity_exists", message: "taken", emailMasked: "a**@example.com" }),
    );
    expect(failure.useEmailCode).toBe(true);
    expect(failure.message).toContain("a**@example.com");
  });

  it.each([
    ["a sign-up that lost a race", hubError(409, { code: "identity_raced", message: "raced" }), "Continue with Google again to open it"],
    ["an account with no wallet", hubError(409, { message: "orphan" }), "Contact Arch support"],
    ["Google switched off on the Hub", hubError(503, { message: "google sign-in is not configured on this Hub" }), "isn't available right now"],
    ["a Hub without the route", hubError(404, { message: "Not found" }), "isn't available right now"],
    ["a rate limit", hubError(429, { message: "Rate limit exceeded" }), "Wait a minute"],
    ["a refused token", hubError(401, { message: "Invalid id token: bad_nonce" }), "couldn't be verified"],
    ["a refused app key", hubError(401, { message: "Invalid API key" }), "API key"],
    ["a Turnkey failure", hubError(502, { message: "Wallet provider did not open the session" }), "if your wallet was already created, this opens it"],
    ["a timeout", new WalletHubTimeoutError("timed out", 30_000), "if your wallet was already created, this opens it"],
    ["no connection to the Hub", new Error("WalletHub network error: Failed to fetch"), "Check your connection"],
  ])("explains %s", (_name, err, words) => {
    const failure = describeGoogleFailure(err);
    expect(failure.message).toContain(words);
    expect(failure.useEmailCode).toBe(false);
  });
});
