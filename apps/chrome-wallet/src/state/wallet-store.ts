/**
 * The wallet state as every extension context uses it. What needs the
 * encryption key runs in the service worker (`wallet-vault.ts`, reached
 * through `vault-client.ts`); this adds the parts that belong to the
 * calling context: ending its Turnkey signing session and applying its
 * diagnostics settings.
 */
import type { AppState, ConnectedSite, WalletAccount } from "./types";
import { closeSigningSession } from "../session/close-session";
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
      await closeSigningSession().catch(() => {});
    }
    return state;
  },

  async connectSite(origin: string, site: ConnectedSite): Promise<boolean> {
    const switched = await vault.connectSite(origin, site);
    // Same rule as setActiveAccount: never stamp for the wrong wallet.
    if (switched) await closeSigningSession().catch(() => {});
    return switched;
  },

  async setActiveAccount(accountId: string): Promise<void> {
    if ((await vault.requireUnlockedState()).activeAccountId !== accountId) {
      // Switching accounts means the next sign needs a session bound
      // to the new sub-org. Drop the current one eagerly so we
      // never accidentally stamp on behalf of the wrong wallet.
      await closeSigningSession();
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
    if (removed) void closeSigningSession().catch(() => {});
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
    const [locked] = await Promise.allSettled([vault.lock(), closeSigningSession(), clearAllHubTokens()]);
    // A page that couldn't reach the service worker must not look locked.
    if (locked.status === "rejected") throw locked.reason;
  },
};

async function applyDiagnosticsHere(): Promise<void> {
  const { debugMode, sentryOptIn } = await vault.getState();
  applyDiagnosticsRuntime({ debugMode, sentryOptIn });
}
