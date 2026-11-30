/**
 * Fresh user verification before revealing a seed phrase or private key.
 *
 * A live Turnkey signing session can outlive the passkey tap or email
 * code that opened it by up to an hour. Signing within that window is
 * fine; showing the secret that controls the wallet is not. Export
 * therefore closes the live session and re-runs the account's own
 * verification (`forceFresh`):
 *
 *   - passkey → one WebAuthn prompt opens a new session.
 *   - email   → throws `EmailSessionNeededError`; the caller shows the
 *               OTP gate and, once the code is accepted, calls this
 *               again with `emailCodeJustVerified` so the session the
 *               OTP just opened is used instead of being torn down
 *               (which would loop back to another code).
 *
 * Linked (external) and watch-only accounts hold no Turnkey key, so
 * there's nothing to export and this refuses them.
 */
import { ensureSigningSessionForAccount } from "./ensure-signing-session";
import { isTurnkeyAccount, type WalletAccount } from "../state/types";

export interface ExportVerificationOptions {
  /** Set only by the OTP gate's success callback, for that one retry. */
  emailCodeJustVerified?: boolean;
}

export async function verifyFreshlyForExport(
  account: WalletAccount,
  opts: ExportVerificationOptions = {},
): Promise<void> {
  if (!isTurnkeyAccount(account)) {
    throw new Error("Only passkey and email wallets can export keys.");
  }
  if (account.authMethod === "email" && opts.emailCodeJustVerified) {
    await ensureSigningSessionForAccount(account);
    return;
  }
  await ensureSigningSessionForAccount(account, { forceFresh: true });
}
