import { isLocalAccount, type AppState } from "./types";

const HAS_RECOVERABLE_ACCOUNT_HINT_KEY = "arch_wallet_has_recoverable_account_hint";
/** Same kind of hint for seed wallets, whose only copy of the phrase is the keystore. */
const HAS_SEED_WALLET_HINT_KEY = "arch_wallet_has_seed_wallet_hint";

/**
 * Public hint -- "does the locked keystore contain at least one
 * Turnkey-backed (passkey / email) wallet?" Stored outside the
 * keystore in `chrome.storage.local` so the Unlock screen, which
 * sees only a sealed keystore, can decide whether to render the
 * "Recover via email" CTA.
 *
 * Why this exists: the email-OTP recovery flow only does anything
 * useful for Turnkey wallets. Linked external wallets (Xverse /
 * UniSat) have no Hub-side recovery -- their keys live in the
 * external wallet, not in our sub-org -- so showing them a "Recover
 * via email" CTA on Unlock just leads to a dead-end "no candidates
 * for this email" screen.
 *
 * Privacy: this leaks one bit ("has the user ever onboarded a
 * passkey/email wallet on this device"). That's strictly less than
 * what the install id already discloses to anything with
 * chrome.storage.local read access, so the trade-off is acceptable.
 *
 * Fail-open semantics: missing hint -> assume true (show the CTA).
 * That preserves the previous behavior for installs that predate
 * this hint, so we never accidentally strip recovery from someone
 * who actually needs it.
 */
export async function writeAccountHints(state: Pick<AppState, "accounts"> | null): Promise<void> {
  try {
    if (state === null) {
      await chrome.storage.local.remove([HAS_RECOVERABLE_ACCOUNT_HINT_KEY, HAS_SEED_WALLET_HINT_KEY]);
      return;
    }
    const hasRecoverable = state.accounts.some(
      (a) => a.kind === "turnkey",
    );
    await chrome.storage.local.set({
      [HAS_RECOVERABLE_ACCOUNT_HINT_KEY]: hasRecoverable,
      [HAS_SEED_WALLET_HINT_KEY]: state.accounts.some(isLocalAccount),
    });
  } catch {
    /* best-effort hint; never block the real keystore write on it */
  }
}

export async function hasRecoverableAccountHint(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get(HAS_RECOVERABLE_ACCOUNT_HINT_KEY);
    const value = result?.[HAS_RECOVERABLE_ACCOUNT_HINT_KEY];
    if (typeof value === "boolean") return value;
    // No hint yet (legacy install / first run) -> fail open so we
    // never accidentally hide recovery from a passkey/email user.
    return true;
  } catch {
    return true;
  }
}

/** Whether the locked keystore holds a seed wallet. Null when this install hasn't recorded it yet. */
export async function hasSeedWalletHint(): Promise<boolean | null> {
  try {
    const value = (await chrome.storage.local.get(HAS_SEED_WALLET_HINT_KEY))?.[HAS_SEED_WALLET_HINT_KEY];
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}
