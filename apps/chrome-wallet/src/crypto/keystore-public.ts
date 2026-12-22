/**
 * The parts of the keystore that need no key: whether one exists, its
 * errors, and the password meter. Wallet pages import this module and
 * never `keystore.ts`, which holds the encryption key and belongs to the
 * service worker (enforced by `ui-isolation.test.ts`).
 */

export const KEYSTORE_KEY = "arch_wallet_keystore";
export const LEGACY_STATE_KEY = "arch_wallet_state";
/**
 * In `chrome.storage.session` while the wallet is unlocked, so open pages
 * notice a lock or unlock. Says only that: it can't open anything.
 */
export const UNLOCKED_MARKER_KEY = "arch_wallet_unlocked";

export interface KeystoreBlob {
  schema: number;
  salt: string;
  iv: string;
  ciphertext: string;
  iterations: number;
  createdAt: number;
  updatedAt: number;
}

export type MigrationStatus =
  | { kind: "fresh" }
  | { kind: "needs_password"; legacyState: unknown }
  | { kind: "sealed"; blob: KeystoreBlob };

export class WrongPasswordError extends Error {
  constructor() {
    super("Incorrect password");
    this.name = "WrongPasswordError";
  }
}

export class KeystoreLockedError extends Error {
  constructor() {
    super("The wallet is locked. Enter your password to continue.");
    this.name = "KeystoreLockedError";
  }
}

export async function readKeystoreBlob(): Promise<KeystoreBlob | null> {
  const result = await chrome.storage.local.get(KEYSTORE_KEY);
  return (result?.[KEYSTORE_KEY] as KeystoreBlob | undefined) ?? null;
}

async function readLegacyState(): Promise<unknown | null> {
  const result = await chrome.storage.local.get(LEGACY_STATE_KEY);
  return result?.[LEGACY_STATE_KEY] ?? null;
}

export const keystoreStatus = {
  /**
   * Returns whether the wallet has a sealed keystore yet. Used by the
   * App router to decide between Onboarding, Unlock, and the normal UI.
   */
  async getMigrationStatus(): Promise<MigrationStatus> {
    const blob = await readKeystoreBlob();
    if (blob) return { kind: "sealed", blob };
    const legacy = await readLegacyState();
    if (legacy && typeof legacy === "object") {
      return { kind: "needs_password", legacyState: legacy };
    }
    return { kind: "fresh" };
  },
};

/**
 * A very lightweight password strength scorer used by the onboarding
 * UI. Returns an integer 0..4 with a short label. Not a substitute for
 * a real password manager, just enough to nudge users away from "1234".
 */
export function scorePasswordStrength(password: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!password) return { score: 0, label: "Empty" };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  const labels = ["Very weak", "Weak", "Fair", "Strong", "Very strong"] as const;
  const clamped = Math.min(score, 4) as 0 | 1 | 2 | 3 | 4;
  return { score: clamped, label: labels[clamped] };
}
