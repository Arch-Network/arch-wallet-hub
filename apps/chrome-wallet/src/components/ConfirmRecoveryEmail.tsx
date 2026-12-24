import { useState } from "react";
import { encryptOtpCodeToBundle } from "@turnkey/crypto";
import type { VerifyRecoveryEmailConfirmResponse, WalletHubClient } from "@arch-network/wallet-hub-sdk";
import { generateRecoveryKeypair } from "../crypto/turnkey-bundle";
import { walletHubErrorStatus } from "../utils/sdk";
import ErrorBanner from "./ErrorBanner";
import {
  CONFIRM_CHANGE,
  CONFIRM_INTRO,
  CONFIRM_LATER,
  CONFIRM_RESEND,
  CONFIRM_TITLE,
  CONFIRM_TOKEN_EXPIRED,
  CONFIRM_UNFINISHED,
  confirmCodeHint,
  confirmErrorMessage,
  isSixDigitCode,
} from "../recovery/confirm-copy";
import type { WalletAccount } from "../state/types";
import {
  RecoveryEmailTokenExpiredError,
  stampTurnkeyUserEmail,
} from "../recovery/stamp-user-email";
import { EmailSessionNeededError } from "../session/ensure-signing-session";
import SessionBootstrapper from "../session/SessionBootstrapper";

type Challenge = {
  challengeId: string;
  otpEncryptionTargetBundle: string;
  emailMasked: string;
};

export default function ConfirmRecoveryEmail({
  client,
  email,
  account,
  forCreate,
  allowLater,
  onConfirmed,
  onLater,
  onChangeEmail,
}: {
  client: WalletHubClient;
  email: string;
  account?: WalletAccount;
  forCreate?: boolean;
  allowLater?: boolean;
  onConfirmed: (result: VerifyRecoveryEmailConfirmResponse) => void;
  onLater?: () => void;
  onChangeEmail?: () => void;
}) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [otpAccount, setOtpAccount] = useState<WalletAccount | null>(null);
  const [pendingVerify, setPendingVerify] = useState<VerifyRecoveryEmailConfirmResponse | null>(null);
  const [unfinished, setUnfinished] = useState(false);

  const sendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const started = await client.startRecoveryEmailConfirm({
        email,
        challengeId: challenge?.challengeId,
        forCreate,
      });
      if (started.alreadyVerified) {
        onConfirmed({ verified: true, recoveryEmailMasked: started.emailMasked });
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

  const finishTurnkeyUpdate = async (verified: VerifyRecoveryEmailConfirmResponse) => {
    if (!verified.needsTurnkeyUpdate) return verified;
    if (!account || !verified.verificationToken || !verified.challengeId || !verified.turnkeyUpdates) {
      throw new Error("Open this wallet, then confirm the email again.");
    }
    try {
      await stampTurnkeyUserEmail({
        account,
        verificationToken: verified.verificationToken,
        updates: verified.turnkeyUpdates,
        challengeId: verified.challengeId,
      });
      setUnfinished(false);
    } catch (e: unknown) {
      setUnfinished(true);
      if (e instanceof EmailSessionNeededError) {
        setOtpAccount(e.account);
        setPendingVerify(verified);
        throw e;
      }
      if (e instanceof RecoveryEmailTokenExpiredError) {
        setPendingVerify(null);
        setChallenge(null);
        throw e;
      }
      throw e;
    }
    return client.completeRecoveryEmailConfirm({ challengeId: verified.challengeId });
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
      const verified = await client.verifyRecoveryEmailConfirm({
        challengeId: challenge.challengeId,
        encryptedOtpBundle,
      });
      const finished = await finishTurnkeyUpdate(verified);
      if (!finished.verified) {
        throw new Error("Could not confirm this email");
      }
      onConfirmed(finished.proofId ? finished : { ...finished, proofId: verified.proofId });
    } catch (e: unknown) {
      if (e instanceof EmailSessionNeededError) return;
      if (e instanceof RecoveryEmailTokenExpiredError) {
        setError(CONFIRM_TOKEN_EXPIRED);
        return;
      }
      const status = walletHubErrorStatus(e);
      const fallback = e instanceof Error ? e.message : "Could not confirm this email";
      setUnfinished((was) => {
        const next = was || Boolean(pendingVerify);
        setError(next ? CONFIRM_UNFINISHED : confirmErrorMessage(status, fallback));
        return next;
      });
    } finally {
      setBusy(false);
    }
  };

  if (otpAccount) {
    return (
      <SessionBootstrapper
        account={otpAccount}
        onReady={() => {
          setOtpAccount(null);
          const verified = pendingVerify;
          setPendingVerify(null);
          if (!verified) return;
          setBusy(true);
          void finishTurnkeyUpdate(verified)
            .then((finished) => {
              if (!finished.verified) throw new Error("Could not confirm this email");
              onConfirmed(finished.proofId ? finished : { ...finished, proofId: verified.proofId });
            })
            .catch((e: unknown) => {
              if (e instanceof EmailSessionNeededError) return;
              if (e instanceof RecoveryEmailTokenExpiredError) {
                setError(CONFIRM_TOKEN_EXPIRED);
                return;
              }
              setError(CONFIRM_UNFINISHED);
            })
            .finally(() => setBusy(false));
        }}
        onCancel={() => {
          setOtpAccount(null);
          setUnfinished(true);
          setError(CONFIRM_UNFINISHED);
        }}
      />
    );
  }

  return (
    <div className="card">
      <h2 className="onboarding-title" style={{ fontSize: 18 }}>{CONFIRM_TITLE}</h2>
      <p className="onboarding-sub">{challenge ? confirmCodeHint(challenge.emailMasked) : CONFIRM_INTRO}</p>
      {unfinished && <p className="onboarding-sub">{CONFIRM_UNFINISHED}</p>}
      {error && <ErrorBanner message={error} />}
      {unfinished && pendingVerify && (
        <button
          className="btn btn-primary btn-full"
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            void finishTurnkeyUpdate(pendingVerify)
              .then((finished) => {
                if (!finished.verified) throw new Error("Could not confirm this email");
                onConfirmed(finished.proofId ? finished : { ...finished, proofId: pendingVerify.proofId });
              })
              .catch((e: unknown) => {
                if (e instanceof EmailSessionNeededError) return;
                if (e instanceof RecoveryEmailTokenExpiredError) {
                  setError(CONFIRM_TOKEN_EXPIRED);
                  return;
                }
                setError(CONFIRM_UNFINISHED);
              })
              .finally(() => setBusy(false));
          }}
        >
          Resume email update
        </button>
      )}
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
