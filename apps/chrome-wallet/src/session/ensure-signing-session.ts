/**
 * Make sure an account has a live Turnkey signing session before a
 * sign call. Used by the Approve popup so the user gets a single
 * WebAuthn prompt (passkey wallets) instead of a `SessionLockedError`
 * the dapp would then surface as "your wallet is locked".
 *
 * Behaviour by account type:
 *   - external  → no-op; signs in the source wallet, no Turnkey
 *                 session involved.
 *   - passkey   → fast path if a session is already live (in-memory
 *                 or rehydrated from `chrome.storage.session`).
 *                 Otherwise calls `openPasskeySessionForAccount`,
 *                 which triggers exactly one WebAuthn prompt.
 *   - email     → fast path if a session is already live; otherwise
 *                 throws `EmailSessionNeededError`. The Approve popup
 *                 maps this to actionable copy ("Open the dashboard
 *                 and verify by email") -- the OTP UI is not wired
 *                 into the Approve popup today.
 *   - Google    → as email; `SessionBootstrapper` shows Google's
 *                 button instead of the code form.
 *
 * Idempotent; safe to call on every sign attempt.
 */
import { sessionManager } from "./SessionManager";
import { walletSessions } from "./wallet-sessions";
import {
  isExternalAccount,
  isGoogleAccount,
  isLocalAccount,
  isWatchAccount,
  type WalletAccount,
} from "../state/types";

export class EmailSessionNeededError extends Error {
  constructor(public readonly account: WalletAccount) {
    super(
      isGoogleAccount(account)
        ? "This wallet signs in with Google. Open the Arch Wallet dashboard and continue with Google, then approve here."
        : "This wallet uses email sign-in. Open the Arch Wallet dashboard and verify by email, then approve here.",
    );
    this.name = "EmailSessionNeededError";
  }
}

export class WatchOnlyAccountError extends Error {
  constructor(public readonly account: WalletAccount) {
    super(
      `Watch-only account "${account.label}" cannot sign. Switch to a signing wallet first.`,
    );
    this.name = "WatchOnlyAccountError";
  }
}

export interface EnsureSigningSessionOptions {
  /**
   * Close any existing session first so the reopen performs a full
   * fresh bootstrap (new IndexedDB keypair + new Turnkey registration)
   * instead of trusting a live-looking session. Used to recover from a
   * session that looks open locally but no longer works upstream (e.g.
   * the shared IndexedDB key was rotated by another extension context,
   * or the Turnkey-side API key aged out) -- the same reset a manual
   * lock/unlock performs, scoped to the signing session. Costs one
   * re-auth ceremony (WebAuthn tap for passkey wallets; the email OTP
   * gate via EmailSessionNeededError for email wallets).
   */
  forceFresh?: boolean;
}

/**
 * For screens that sign without `ensureSigningSessionForAccount`: throws
 * `EmailSessionNeededError` when an email or Google wallet has no live
 * session, so the screen can show the sign-in gate. Other wallets pass
 * through and fail in the signer as before.
 */
export async function requireSignInSession(account: WalletAccount): Promise<void> {
  if (account.authMethod !== "email") return;
  if (!(await sessionManager.ensureClient(account.id))) throw new EmailSessionNeededError(account);
}

export async function ensureSigningSessionForAccount(
  account: WalletAccount,
  opts: EnsureSigningSessionOptions = {},
): Promise<void> {
  // Watch-only is checked first: the UI gates should prevent reaching
  // this function with a watch account, but the throw guarantees that
  // a code path slipping past a gate produces a clear error rather
  // than a confusing "session not found" lower down the stack.
  if (isWatchAccount(account)) {
    throw new WatchOnlyAccountError(account);
  }
  if (isExternalAccount(account)) return;
  if (isLocalAccount(account)) return;

  if (opts.forceFresh) {
    await sessionManager.close();
  } else {
    const existing = await sessionManager.ensureClient(account.id);
    if (existing) return;
  }

  if (account.authMethod === "passkey") {
    await walletSessions.openPasskeySessionForAccount(account);
    return;
  }

  if (account.authMethod === "wallet") {
    await walletSessions.openWalletSessionForAccount(account);
    return;
  }

  if (account.authMethod === "email") {
    throw new EmailSessionNeededError(account);
  }

  throw new Error(
    `ensureSigningSessionForAccount: unsupported authMethod "${account.authMethod}"`,
  );
}
