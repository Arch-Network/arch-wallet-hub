/**
 * "Continue with Google": one call creates the wallet or opens it, and
 * registers this device's signing key with Turnkey either way.
 *
 * The key is made first, because Google's token is bound to it, and is
 * written to IndexedDB only once the wallet is stored and unlocked. So a
 * closed Google window leaves the session already on this device alone.
 */

import { WalletHubError, type OAuthSignInResponse } from "@arch-network/wallet-hub-sdk";
import type { WalletAccount } from "../state/types";
import { walletStore } from "../state/wallet-store";
import { writeHubToken } from "../utils/hub-session-store";
import {
  createStandaloneHubClient,
  deriveArchAccountAddress,
  formatWalletHubError,
  isWalletHubAuthError,
} from "../utils/sdk";
import { isTimeoutError } from "../utils/timeout";
import { keepWalletWindowOpen } from "../utils/wallet-autoclose";
import { createEmailSessionKey, installEmailSessionKey } from "./bootstrap-email";
import { GoogleSignInRefused, requestGoogleIdToken, type GoogleRefusal } from "./google-oidc";
import { sessionManager } from "./SessionManager";
import { walletSessions } from "./wallet-sessions";

/** The Hub's answer, without the Arch ID token the wallet has no use for. */
export type GoogleWallet = Omit<OAuthSignInResponse, "idToken" | "idTokenExpiresAt">;

export interface GoogleSignIn {
  wallet: GoogleWallet;
  /** The key Turnkey now honours for `wallet`. Not on disk yet. */
  keyPair: CryptoKeyPair;
}

/** Google opened a wallet other than the one being unlocked. */
export class DifferentGoogleWalletError extends Error {
  constructor() {
    super("The Google account opens a different wallet");
    this.name = "DifferentGoogleWalletError";
  }
}

/** The Hub signed the person in but didn't say which wallet is theirs. */
class IncompleteGoogleWalletError extends Error {
  constructor() {
    super("The Hub's answer names no wallet");
    this.name = "IncompleteGoogleWalletError";
  }
}

export async function signInWithGoogle(opts: {
  loginHint?: string;
  /**
   * Runs between Google's answer and the Hub call, which may create a
   * wallet. Return false to stop there because the person has cancelled.
   */
  onGoogleAnswer?: () => boolean;
} = {}): Promise<GoogleSignIn> {
  // Google's window takes focus, which would close the wallet's.
  const release = keepWalletWindowOpen();
  try {
    const { client } = await createStandaloneHubClient(
      "Missing Wallet Hub API key. Set WXT_HUB_API_KEY_DEV in apps/chrome-wallet/.env.local and rebuild.",
    );
    const { keyPair, publicKeyHex } = await createEmailSessionKey();
    const oidcToken = await requestGoogleIdToken({ publicKeyHex, loginHint: opts.loginHint });
    if (opts.onGoogleAnswer?.() === false) throw new GoogleSignInRefused("closed");
    const { idToken: _idToken, idTokenExpiresAt: _expires, ...wallet } = await client.signInWithOAuth({
      provider: "google",
      oidcToken,
      publicKey: publicKeyHex,
    });
    if (!wallet.externalUserId || !wallet.defaultAddress || !wallet.defaultPublicKeyHex) {
      throw new IncompleteGoogleWalletError();
    }
    return { wallet, keyPair };
  } finally {
    release();
  }
}

/** The account to store for a Google sign-in. See `WalletAccount.signInProvider`. */
export function googleAccount(wallet: GoogleWallet, label: string): WalletAccount {
  const publicKeyHex = wallet.defaultPublicKeyHex ?? "";
  return {
    id: wallet.resourceId,
    label: label.trim() || "Google Wallet",
    btcAddress: wallet.defaultAddress ?? "",
    publicKeyHex,
    archAddress: publicKeyHex ? deriveArchAccountAddress(publicKeyHex) : undefined,
    kind: "turnkey",
    turnkeyResourceId: wallet.resourceId,
    organizationId: wallet.organizationId,
    authMethod: "email",
    signInProvider: "google",
    hubUserId: wallet.externalUserId,
    recoveryEmail: wallet.email ?? undefined,
    createdAt: Date.now(),
  };
}

/** Open the signing session of `account`, which must be stored and unlocked, with the key `signIn` registered. */
export async function openGoogleSession(account: WalletAccount, { wallet, keyPair }: GoogleSignIn): Promise<void> {
  if (wallet.organizationId !== account.organizationId) throw new DifferentGoogleWalletError();
  // The wallet may have locked while Google's window was open. A locked
  // wallet must not be left with a key that still signs.
  await walletStore.requireUnlockedState();
  const expiresAtMs = Date.parse(wallet.sessionExpiresAt);
  await writeHubToken(
    wallet.externalUserId,
    account.id,
    wallet.sessionToken,
    Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 23 * 60 * 60 * 1000,
  );
  await sessionManager.releaseForKeyRotation();
  try {
    const stamper = await installEmailSessionKey(keyPair);
    await walletSessions.openEmailSession({ stamper, account });
  } catch (err) {
    await sessionManager.close().catch(() => {});
    throw err;
  }
}

export interface GoogleFailure {
  message: string;
  /** The email already has a wallet that an emailed code opens. */
  useEmailCode: boolean;
}

const REFUSALS: Record<GoogleRefusal, string> = {
  closed: "The Google window closed before you finished. Continue with Google to try again.",
  denied: "Google didn't share your account with Arch Wallet. Try again and allow it, or go back and sign in another way.",
  offline: "Google's sign-in page didn't load. Check your connection, then try again.",
  unsupported: "This browser can't open Google's sign-in window. Go back and sign in another way.",
  error: "Google didn't finish signing you in. Continue with Google to try again.",
};

/** The JSON body the SDK appends to a Hub error's message. */
function hubErrorBody(err: WalletHubError): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(/\{.*\}$/s.exec(err.message)?.[0] ?? "");
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function hubFailureMessage(err: WalletHubError): string {
  if (isWalletHubAuthError(err)) return formatWalletHubError(err);
  switch (err.status) {
    case 401:
      return "Google's answer couldn't be verified. Continue with Google to try again.";
    case 404:
    case 503:
      return "Google sign-in isn't available right now. Try again later, or sign in another way.";
    case 409:
      return err.code === "identity_raced"
        ? "Your wallet was just set up in another window. Continue with Google again to open it."
        : "This Google account is linked to an Arch account that has no wallet. Contact Arch support.";
    case 429:
      return "Too many sign-in attempts. Wait a minute, then continue with Google again.";
    default:
      return UNFINISHED;
  }
}

const UNFINISHED =
  "The server didn't finish signing you in. Continue with Google again: if your wallet was already created, this opens it.";

/** What to tell the person, and whether an emailed code is their way in. */
export function describeGoogleFailure(err: unknown): GoogleFailure {
  const failure = (message: string): GoogleFailure => ({ message, useEmailCode: false });
  if (err instanceof GoogleSignInRefused) return failure(REFUSALS[err.reason]);
  if (err instanceof DifferentGoogleWalletError) {
    return failure("That Google account opens a different wallet. Continue with Google and pick the account this wallet uses.");
  }
  if (err instanceof IncompleteGoogleWalletError) {
    return failure("Google signed you in, but the server didn't send your wallet's details. Nothing was saved. Try again in a minute.");
  }
  if (err instanceof WalletHubError && err.code === "identity_exists") {
    const masked = hubErrorBody(err).emailMasked;
    const email = typeof masked === "string" ? masked : "this email";
    return {
      message: `An Arch wallet already uses ${email}, and Google can't open it yet. Use a code sent to that email instead.`,
      useEmailCode: true,
    };
  }
  if (isTimeoutError(err)) return failure(UNFINISHED);
  if (err instanceof WalletHubError) return failure(hubFailureMessage(err));
  const message = err instanceof Error ? err.message : "";
  if (/network error/i.test(message)) {
    return failure("Couldn't reach the Arch server. Check your connection, then continue with Google again.");
  }
  return failure(message || REFUSALS.error);
}
