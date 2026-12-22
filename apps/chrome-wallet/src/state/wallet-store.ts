/**
 * The wallet state as every extension context uses it. What needs the
 * encryption key runs in the service worker (`wallet-vault.ts`, reached
 * through `vault-client.ts`); this adds the parts that belong to the
 * calling page: its Turnkey signing session and its diagnostics settings.
 */
import { type AppState, type WalletAccount, isExternalAccount } from "./types";
import type { IndexedDbStamper } from "@turnkey/indexed-db-stamper";
import { passkeyBootstrap } from "../session/bootstrap-passkey";
import { walletBootstrap } from "../session/bootstrap-wallet";
import { sessionManager } from "../session/SessionManager";
import { ensureHubSession } from "../utils/hub-session";
import { clearAllHubTokens } from "../utils/hub-session-store";
import { applyDiagnosticsRuntime } from "../utils/log";
import { getOrCreateInstallId, setInstallId } from "./install-id";
import { vault } from "./vault-client";

export const walletStore = {
  ...vault,

  /** Read the install id used as the external user id at the Hub. */
  getInstallId: getOrCreateInstallId,
  setInstallId,

  async initialize(): Promise<void> {
    // Ensure an install id exists from the very first background boot
    // so per-install scoping is always available downstream.
    await getOrCreateInstallId();
  },

  /**
   * Finish email recovery on a device whose keystore is unlocked: put
   * the recovered wallet back into the existing state (replacing the
   * row for the same wallet, else adding it) and make it active. The
   * password, network, other wallets, contacts, connected sites and
   * Hub settings are kept. `completeOnboarding` is only for a device
   * with no keystore to keep.
   */
  async recoverAccount(account: WalletAccount): Promise<AppState> {
    const previousActive = (await vault.requireUnlockedState()).activeAccountId;
    const state = await vault.recoverAccount(account);
    if (previousActive !== state.activeAccountId) {
      // Same rule as setActiveAccount: never stamp for the wrong wallet.
      await sessionManager.close().catch(() => {});
    }
    return state;
  },

  async setActiveAccount(accountId: string): Promise<void> {
    if ((await vault.requireUnlockedState()).activeAccountId !== accountId) {
      // Switching accounts means the next sign needs a session bound
      // to the new sub-org. Drop the current one eagerly so we
      // never accidentally stamp on behalf of the wrong wallet.
      await sessionManager.close();
    }
    await vault.setActiveAccount(accountId);
  },

  async forgetAccount(accountId: string): Promise<boolean> {
    const removed = await vault.forgetAccount(accountId);
    // Any in-flight session is now stale. Start cleanup after the
    // account removal is already durable so IndexedDB cleanup can
    // never block the user's escape hatch. `SessionManager.close()`
    // clears its in-memory active-session fields before its first
    // await, so callers stop seeing the removed account immediately
    // even though IndexedDB deletion finishes best-effort later.
    if (removed) void sessionManager.close().catch(() => {});
    return removed;
  },

  async setSentryOptIn(enabled: boolean): Promise<void> {
    await vault.setSentryOptIn(enabled);
    await applyDiagnosticsHere();
  },

  async setDebugMode(enabled: boolean): Promise<void> {
    await vault.setDebugMode(enabled);
    await applyDiagnosticsHere();
  },

  async lock(): Promise<void> {
    // The keystore key goes first, and nothing waits for anything else:
    // session cleanup that is slow, hangs or fails must not leave the
    // wallet unlocked.
    //
    // The session goes too, since it isn't covered by the keystore key:
    // with its IndexedDB blob a stolen device could still stamp
    // activities for the remaining server-side expiration window. So do
    // cached Hub session tokens, so a re-unlock mints new ones.
    const [locked] = await Promise.allSettled([vault.lock(), sessionManager.close(), clearAllHubTokens()]);
    // A page that couldn't reach the service worker must not look locked.
    if (locked.status === "rejected") throw locked.reason;
  },

  /**
   * Return the session TTL the next `openSession*` call should use.
   * Tied to the user's auto-lock setting (minutes -> seconds), which
   * gives us "the session lives exactly as long as the wallet would
   * stay unlocked anyway." If the user explicitly disabled
   * auto-lock (autoLockMinutes <= 0), we still cap at the
   * MAX_SESSION_TTL_SECONDS hard ceiling via SessionManager.
   */
  sessionTtlSecondsFromState(state: AppState): number {
    const mins = Number.isFinite(state.autoLockMinutes)
      ? Math.max(1, Math.floor(state.autoLockMinutes))
      : 60;
    return mins * 60;
  },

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
    const state = await vault.requireUnlockedState();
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
    const state = await vault.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: this.sessionTtlSecondsFromState(state),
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
    const state = await vault.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: this.sessionTtlSecondsFromState(state),
      bootstrap: walletBootstrap,
    });
    void ensureHubSession(account, state.network);
  },

  /**
   * Session length the next OTP_LOGIN_V2 should request. Matches the
   * auto-lock window `openEmailSession` adopts the key for.
   */
  async emailSessionTtlSeconds(): Promise<number> {
    const state = await vault.requireUnlockedState();
    return this.sessionTtlSecondsFromState(state);
  },

  /**
   * Open a Turnkey IndexedDB session for the active account. The
   * stamper's public key was already registered by OTP_LOGIN_V2;
   * this does not decrypt a credential bundle or stamp STAMP_LOGIN.
   */
  async openEmailSession(args: { stamper: IndexedDbStamper }): Promise<void> {
    const state = await vault.requireUnlockedState();
    const account = state.activeAccountId
      ? state.accounts.find((a) => a.id === state.activeAccountId)
      : null;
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
      ttlSeconds: this.sessionTtlSecondsFromState(state),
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
      const state = await vault.requireUnlockedState();
      if (!state.activeAccountId) return false;
      return sessionManager.getClient(state.activeAccountId) !== null;
    } catch {
      return false;
    }
  },
};

async function applyDiagnosticsHere(): Promise<void> {
  const { debugMode, sentryOptIn } = await vault.getState();
  applyDiagnosticsRuntime({ debugMode, sentryOptIn });
}
