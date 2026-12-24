import { useState } from "react";
import { encryptOtpCodeToBundle } from "@turnkey/crypto";
import type { WalletHubClient } from "@arch-network/wallet-hub-sdk";
import { generateRecoveryKeypair } from "../crypto/turnkey-bundle";
import { walletHubErrorStatus } from "../utils/sdk";
import ErrorBanner from "./ErrorBanner";
import {
  CONFIRM_CHANGE,
  CONFIRM_INTRO,
  CONFIRM_LATER,
  CONFIRM_RESEND,
  CONFIRM_TITLE,
  confirmCodeHint,
  confirmErrorMessage,
  isSixDigitCode,
} from "../recovery/confirm-copy";

type Challenge = {
  challengeId: string;
  otpEncryptionTargetBundle: string;
  emailMasked: string;
};

export default function ConfirmRecoveryEmail({
  client,
  email,
  allowLater,
  onConfirmed,
  onLater,
  onChangeEmail,
}: {
  client: WalletHubClient;
  email: string;
  allowLater?: boolean;
  onConfirmed: () => void;
  onLater?: () => void;
  onChangeEmail?: () => void;
}) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const started = await client.startRecoveryEmailConfirm({
        email,
        challengeId: challenge?.challengeId,
      });
      if (started.alreadyVerified) {
        onConfirmed();
        return;
      }
      setChallenge({
        challengeId: started.challengeId,
        otpEncryptionTargetBundle: started.otpEncryptionTargetBundle,
        emailMasked: started.emailMasked,
      });
      setCode("");
    } catch (e: unknown) {
      const status = walletHubErrorStatus(e);
      setError(confirmErrorMessage(status, e instanceof Error ? e.message : "Could not send a code"));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!challenge || !isSixDigitCode(code)) {
      setError("Enter the 6-digit code from the email");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const keypair = await generateRecoveryKeypair();
      const encryptedOtpBundle = await encryptOtpCodeToBundle(
        code.trim(),
        challenge.otpEncryptionTargetBundle,
        keypair.publicKeyHex,
      );
      await client.verifyRecoveryEmailConfirm({
        challengeId: challenge.challengeId,
        encryptedOtpBundle,
      });
      onConfirmed();
    } catch (e: unknown) {
      const status = walletHubErrorStatus(e);
      setError(confirmErrorMessage(status, e instanceof Error ? e.message : "Could not confirm this email"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h2 className="onboarding-title" style={{ fontSize: 18 }}>{CONFIRM_TITLE}</h2>
      <p className="onboarding-sub">{challenge ? confirmCodeHint(challenge.emailMasked) : CONFIRM_INTRO}</p>
      {error && <ErrorBanner message={error} />}
      {!challenge ? (
        <button className="btn btn-primary btn-full" disabled={busy} onClick={() => void sendCode()}>
          {busy ? "Sending..." : "Send code"}
        </button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <label className="onboarding-field-label" htmlFor="confirm-recovery-email-code">Code</label>
          <input
            id="confirm-recovery-email-code"
            className="input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="123456"
          />
          <button className="btn btn-primary btn-full" type="submit" disabled={busy || code.length !== 6} style={{ marginTop: 8 }}>
            Confirm email
          </button>
          <button className="btn btn-link" type="button" disabled={busy} onClick={() => void sendCode()}>
            {CONFIRM_RESEND}
          </button>
        </form>
      )}
      {onChangeEmail && (
        <button className="btn btn-link" type="button" onClick={onChangeEmail}>
          {CONFIRM_CHANGE}
        </button>
      )}
      {allowLater && onLater && (
        <button className="btn btn-link" type="button" onClick={onLater}>
          {CONFIRM_LATER}
        </button>
      )}
    </div>
  );
}
