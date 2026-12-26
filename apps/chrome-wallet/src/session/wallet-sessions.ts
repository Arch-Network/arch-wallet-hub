/**
 * Opening Turnkey signing sessions for the wallet's accounts.
 *
 * Extension pages only: these pull in the Turnkey SDKs, so they are kept
 * out of `wallet-store`, which the service worker bundles. Closing a
 * session stays with the store (see `close-session.ts`).
 */
import type { IndexedDbStamper } from "@turnkey/indexed-db-stamper";
import { walletStore } from "../state/wallet-store";
import { isExternalAccount, type AppState, type WalletAccount } from "../state/types";
import { ensureHubSession } from "../utils/hub-session";
import { passkeyBootstrap } from "./bootstrap-passkey";
import { walletBootstrap } from "./bootstrap-wallet";
import { MAX_SESSION_TTL_SECONDS } from "./constants";
import { sessionManager } from "./SessionManager";

/**
 * Session TTL tied to the user's auto-lock setting (minutes -> seconds),
 * so "the session lives exactly as long as the wallet would stay
 * unlocked anyway." Capped here too, because the Hub refuses a longer
 * email session instead of shortening it.
 */
function sessionTtlSecondsFromState(state: AppState): number {
  const mins = Number.isFinite(state.autoLockMinutes)
    ? Math.max(1, Math.floor(state.autoLockMinutes))
    : 60;
  return Math.min(mins * 60, MAX_SESSION_TTL_SECONDS);
}

export const walletSessions = {
  /**
   * Open a Turnkey IndexedDB session for the active account using
   * the user's existing passkey. Triggers exactly one WebAuthn
   * prompt; subsequent signs within the session window are silent.
   *
   * Resolves with no return value; the session lives in the
   * shared `sessionManager`, and `signerForAccount(...)` picks it
   * up from there.
   */
  async openPasskeySession(): Promise<void> {
    const state = await walletStore.requireUnlockedState();
    const account = state.activeAccountId
      ? state.accounts.find((a) => a.id === state.activeAccountId)
      : null;
    if (!account) throw new Error("No active account to open a session for");
    await this.openPasskeySessionForAccount(account);
  },

  /**
   * Same as `openPasskeySession`, but for an explicitly-named account
   * instead of the currently-active one. The Approve popup needs this:
   * a dapp may have been granted access to account X while the user
   * has since switched the dashboard's active account to Y. Re-opening
   * the session for Y when the dapp wants to sign with X would produce
   * a `SessionLockedError` on the next sign attempt.
   */
  async openPasskeySessionForAccount(account: WalletAccount): Promise<void> {
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "passkey") {
      throw new Error(
        `openPasskeySessionForAccount called for a ${account.authMethod} wallet; use openEmailSession instead`,
      );
    }
    const state = await walletStore.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: sessionTtlSecondsFromState(state),
      bootstrap: passkeyBootstrap,
    });
    // Phase 2a: opportunistically mint a Hub session token reusing the
    // session we just opened. Fire-and-forget + fail-soft: never blocks
    // or breaks unlock (see utils/hub-session.ts).
    void ensureHubSession(account, state.network);
  },

  /**
   * Open a Turnkey IndexedDB signing session for a wallet-authenticated
   * (SIWE / SIWS) account by stamping one STAMP_LOGIN activity with the
   * user's Ethereum or Solana wallet.
   */
  async openWalletSessionForAccount(account: WalletAccount): Promise<void> {
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "wallet") {
      throw new Error(
        `openWalletSessionForAccount called for a ${account.authMethod} wallet`,
      );
    }
    const state = await walletStore.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: sessionTtlSecondsFromState(state),
      bootstrap: walletBootstrap,
    });
    void ensureHubSession(account, state.network);
  },

  /**
   * Session length the next OTP_LOGIN_V2 should request. Matches the
   * auto-lock window `openEmailSession` adopts the key for.
   */
  async emailSessionTtlSeconds(): Promise<number> {
    const state = await walletStore.requireUnlockedState();
    return sessionTtlSecondsFromState(state);
  },

  /**
   * Open a Turnkey IndexedDB session for `account`, by default the
   * active one. The stamper's public key was already registered by
   * OTP_LOGIN_V2 (or OAUTH_LOGIN, for a Google wallet);
   * this does not decrypt a credential bundle or stamp STAMP_LOGIN.
   */
  async openEmailSession(args: { stamper: IndexedDbStamper; account?: WalletAccount }): Promise<void> {
    const state = await walletStore.requireUnlockedState();
    const account =
      args.account ??
      (state.activeAccountId ? state.accounts.find((a) => a.id === state.activeAccountId) : null);
    if (!account) throw new Error("No active account to open a session for");
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "email") {
      throw new Error(
        `openEmailSession called for a ${account.authMethod} wallet; use openPasskeySession instead`,
      );
    }
    await sessionManager.adoptRegisteredStamper({
      account,
      ttlSeconds: sessionTtlSecondsFromState(state),
      stamper: args.stamper,
    });
    // Phase 2a: see openPasskeySessionForAccount.
    void ensureHubSession(account, state.network);
  },

  /**
   * Read-only view: does the active account currently have a live
   * session? UI uses this to decide whether the next sign will be
   * silent or will trigger a re-auth (passkey prompt / OTP).
   */
  async hasActiveSession(): Promise<boolean> {
    try {
      const state = await walletStore.requireUnlockedState();
      if (!state.activeAccountId) return false;
      return sessionManager.getClient(state.activeAccountId) !== null;
    } catch {
      return false;
    }
  },
};
