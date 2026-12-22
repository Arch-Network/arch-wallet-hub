import { clearAllHubTokens } from "../utils/hub-session-store";

const INSTALL_ID_KEY = "arch_wallet_install_id";

/** The install id used as the external user id at the Hub. */
export async function getOrCreateInstallId(): Promise<string> {
  try {
    const result = await chrome.storage.local.get(INSTALL_ID_KEY);
    const existing = result?.[INSTALL_ID_KEY];
    if (typeof existing === "string" && existing.length > 0) return existing;
    const id =
      self.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Overwrite the local install id. Used by the email-recovery flow:
 * on a fresh device the install id is random, but Hub APIs are keyed
 * to the externalUserId the wallet was originally bound to, so after
 * recovery we re-bind locally so future calls hit the right user.
 * Idempotent.
 */
export async function setInstallId(id: string): Promise<void> {
  if (!id) return;
  try {
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
  } catch {
    // Best-effort; if storage is unavailable the install id helper
    // falls back to its random value -- recovery still completes but
    // the user may need to retry connectivity-bound actions.
  }
}

/**
 * Replace the install id with a fresh random one. The install id is the
 * Hub `externalUserId`; once every wallet is gone from this device the
 * old id still names a Hub user with credentials, and the Hub refuses
 * to attach a new passkey or linked wallet to that user without its
 * session (401 "Missing or malformed session bearer"). A fresh id lets
 * the next onboarding start as a new Hub user. The old wallets stay
 * reachable through email recovery, which rebinds the id.
 */
export async function rotateInstallId(): Promise<void> {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
  } catch {
    // Best-effort: never block a reset or a last-wallet forget on it.
  }
  // Bearers were minted for the old id; they can never be used again.
  await clearAllHubTokens().catch(() => {});
}
