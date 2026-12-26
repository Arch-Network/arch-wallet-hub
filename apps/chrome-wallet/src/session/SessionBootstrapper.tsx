/**
 * SessionBootstrapper -- the gate that opens an email wallet's signing
 * session: an emailed code, or Google for a wallet that signs in with it
 * (`GoogleSessionGate.tsx`). The rest of this file is the emailed code.
 *
 * Lifecycle:
 *   - Mounted whenever the active account is `authMethod === "email"`
 *     AND no Turnkey session is currently open (sessionManager
 *     returns null).
 *   - Step 1: auto-send an OTP to the account's recoveryEmail. The
 *     user sees a "we sent a code to you@example.com" banner.
 *   - Step 2: user types the 6-digit code. The code is encrypted to
 *     the IndexedDB session key (`encryptOtpCodeToBundle`) and sent
 *     as `encryptedOtpBundle`. OTP_LOGIN_V2 registers that key;
 *     `openEmailSession` adopts it. The plaintext code never leaves
 *     this page, and nothing decrypts a credentialBundle.
 *
 * Why this lives in `src/session/` and not in a top-level page:
 *   - It's a *gate*, not a route. The same bootstrapper has to run
 *     after onboarding (fresh email wallet), after unlock (existing
 *     email wallet, prior session expired), and any time auto-lock
 *     trips while an email wallet is active. Co-locating it with
 *     the SessionManager keeps the "session lifecycle" code in one
 *     place.
 *
 * Failure modes:
 *   - Wrong OTP: surfaced inline; the Hub increments attempts and
 *     eventually 429s, at which point the user can re-init.
 *   - Network blip mid-bootstrap: once verify may have reached the
 *     Hub (it answered, it timed out, or it says the challenge is
 *     spent) the code can't be used again, so we start over with a
 *     fresh challenge and a new code instead of asking for this one
 *     again. A wrong code keeps the user on the code screen; the
 *     Hub's 3-attempt cap protects against guessing.
 *   - User backs out: caller can dismiss by calling onCancel
 *     (currently just locks the wallet on dismissal so we never
 *     leave the popup in a half-authenticated state).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { RecoveryEmailCandidate } from "@arch-network/wallet-hub-sdk";
import { useNavigate } from "react-router-dom";
import { encryptOtpCodeToBundle } from "@turnkey/crypto";
import { walletStore } from "../state/wallet-store";
import { sessionManager } from "./SessionManager";
import { walletSessions } from "./wallet-sessions";
import {
  createEmailSessionKey,
  installEmailSessionKey,
  signOtpLoginWithKeyPair,
} from "./bootstrap-email";
import { isGoogleAccount, type WalletAccount } from "../state/types";
import GoogleSessionGate from "./GoogleSessionGate";
import { isSpentRecoveryChallenge } from "../state/recovery-session";
import { createStandaloneHubClient } from "../utils/sdk";
import { log } from "../utils/log";
import { isTimeoutError, withTimeout } from "../utils/timeout";
import ErrorBanner from "../components/ErrorBanner";
import ArchIcon from "../components/ArchIcon";

interface Props {
  account: WalletAccount;
  /**
   * Other accounts on this install. Surfaces a "Switch wallet"
   * affordance from the error state when the user is stuck on a
   * particular wallet but has working alternatives.
   */
  otherAccounts?: WalletAccount[];
  /** Fires after the session is open and the wallet can sign again. */
  onReady: () => void;
  /** Fires if the user backs out; caller is expected to lock again. */
  onCancel: () => void;
  /**
   * Called when the user forgets *this* account (removes it locally).
   * Caller is expected to refresh state -- after the forget completes,
   * either there's a new active account or the wallet is empty and
   * the caller should send the user to onboarding.
   */
  onAccountForgotten?: () => void | Promise<void>;
  /** Called when the user picks a different account from the picker. */
  onSwitchAccount?: (accountId: string) => void;
}

type Stage = "init" | "otp" | "verifying" | "ready" | "error";

/**
 * /init answers 200 with no candidates when this email has no wallet the
 * Hub can open. That is the same lookup Recover via email uses, and it is
 * not a rate limit (those are a separate server log). Don't tell the user
 * to wait, and don't send them through Recover.
 */
export const EMPTY_RECOVERY_CANDIDATES_MESSAGE =
  "No wallet we can verify is on file for this email. Forget this wallet on this device and sign in again with the email that opens it.";

/** Courtesy gap so Retry cannot hammer /init while the screen is already showing a definitive empty result. */
const EMPTY_CANDIDATE_RETRY_SECONDS = 3;

function candidateMatchesAccount(
  candidate: RecoveryEmailCandidate,
  account: WalletAccount,
): boolean {
  if (candidate.resourceId && candidate.resourceId === account.turnkeyResourceId) {
    return true;
  }
  if (candidate.defaultAddress && candidate.defaultAddress === account.btcAddress) {
    return true;
  }
  return false;
}

export default function SessionBootstrapper(props: Props) {
  if (isGoogleAccount(props.account)) {
    return <GoogleSessionGate account={props.account} onReady={props.onReady} onCancel={props.onCancel} />;
  }
  return <EmailSessionBootstrapper {...props} />;
}

function EmailSessionBootstrapper({
  account,
  otherAccounts = [],
  onReady,
  onCancel,
  onAccountForgotten,
  onSwitchAccount,
}: Props) {
  const navigate = useNavigate();
  const [stage, setStage] = useState<Stage>("init");
  const [error, setError] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [candidateToken, setCandidateToken] = useState<string | null>(null);
  const [otpTargetBundle, setOtpTargetBundle] = useState<string | null>(null);
  const [emailMasked, setEmailMasked] = useState<string>("");
  const [confirmingForget, setConfirmingForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [resending, setResending] = useState(false);
  // Seconds left before another resend is allowed. The Hub enforces a
  // real per-challenge cooldown/cap; this is a courtesy throttle so the
  // user can't hammer the button (and so a 429 isn't the first thing
  // they hit).
  const [resendCooldown, setResendCooldown] = useState(0);
  // Empty /init is terminal for this attempt. Retry stays disabled until
  // the cooldown elapses, and the effect does not fire again on its own.
  const [emptyCandidates, setEmptyCandidates] = useState(false);
  const [retryCooldown, setRetryCooldown] = useState(0);

  const forgetCurrentAccount = useCallback(async () => {
    if (forgetting) return;
    setForgetting(true);
    setError(null);
    try {
      await walletStore.forgetAccount(account.id);
      await onAccountForgotten?.();
      navigate("/", { replace: true });
      // This component is itself the stale gate we're escaping from.
      // Force a view reload after the durable local state update so
      // React cannot keep rendering the old active account prop while
      // storage listeners catch up.
      setTimeout(() => globalThis.location.reload(), 0);
    } catch (e: any) {
      setError(e?.message || "Failed to forget wallet");
      setForgetting(false);
    }
  }, [account.id, forgetting, navigate, onAccountForgotten]);

  const recoveryEmail = useMemo(
    () => account.recoveryEmail?.trim() ?? "",
    [account.recoveryEmail],
  );

  // `noEmailOnFile` is a terminal state -- "Retry" would just hit
  // the same guard. We surface specific recovery paths instead.
  const noEmailOnFile = !recoveryEmail;

  const buildClient = useCallback(async () => {
    const { client } = await createStandaloneHubClient(
      "Missing Wallet Hub API key. Set WXT_HUB_API_KEY_DEV in apps/chrome-wallet/.env.local and rebuild.",
    );
    return client;
  }, []);

  /**
   * The current challenge can't be verified again (the Hub consumed
   * or expired it, or may have). Drop it and go back to "init", which
   * mints a fresh challenge and emails a new code. `notice` stays on
   * screen through the restart.
   */
  const restartWithFreshChallenge = useCallback((notice: string) => {
    setChallengeId(null);
    setCandidateToken(null);
    setOtpTargetBundle(null);
    setOtp("");
    setResendCooldown(0);
    setError(notice);
    setStage("init");
  }, []);

  // Auto-fire init on mount. The Hub's rate limiter prevents a
  // mounting storm from spamming OTPs; we also guard with stage.
  //
  // Timeout posture: if the Hub never responds (DNS blackhole, ALB
  // 504, etc.) the spinner would otherwise show forever. We race
  // the request against a hard 20s deadline and surface a
  // human-readable error so the user can hit Retry or Forget
  // instead of staring at a stuck spinner.
  useEffect(() => {
    if (stage !== "init") return;
    if (!recoveryEmail) {
      setError(
        "This wallet has no recovery email on file. Re-create it or recover via Settings.",
      );
      setStage("error");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const client = await buildClient();
        const timeoutMs = 20_000;
        const res = await withTimeout(
          client.initRecoveryEmail({ email: recoveryEmail }),
          timeoutMs,
          "init-timeout",
        );
        if (cancelled) return;
        if (res.candidates.length === 0) {
          // Definitive: the Hub has nothing to send a code to. Stay on
          // the error stage; do not flip back to "init" (that would
          // send another request immediately).
          setEmptyCandidates(true);
          setRetryCooldown(EMPTY_CANDIDATE_RETRY_SECONDS);
          setError(EMPTY_RECOVERY_CANDIDATES_MESSAGE);
          setStage("error");
          return;
        }
        setEmptyCandidates(false);
        // Unlocking is account-specific. The same email may back multiple
        // wallets, so choose the candidate tied to this local account instead
        // of spending the OTP against whichever wallet the Hub returned first.
        const candidate =
          res.candidates.find((c) => candidateMatchesAccount(c, account)) ??
          (res.candidates.length === 1 ? res.candidates[0] : null);
        if (!candidate) {
          throw new Error(
            "We found wallet(s) for this email, but none match the active wallet. " +
              "Lock and use Recover via email if you want to restore one of them.",
          );
        }
        const started = await client.startRecoveryEmailOtpV2({
          challengeId: res.challengeId,
          candidateToken: candidate.candidateToken,
          email: recoveryEmail,
        });
        if (!started.otpEncryptionTargetBundle) {
          throw new Error("The recovery server did not return an encryption target. Update the wallet and try again.");
        }
        setChallengeId(res.challengeId);
        setCandidateToken(candidate.candidateToken);
        setOtpTargetBundle(started.otpEncryptionTargetBundle);
        setEmailMasked(started.emailMasked || res.emailMasked);
        setStage("otp");
      } catch (e: any) {
        if (cancelled) return;
        setEmptyCandidates(false);
        const isTimeout = isTimeoutError(e);
        setError(
          isTimeout
            ? "Couldn't reach the recovery server. Check your connection and retry, or forget this wallet to start over."
            : e?.message || "Failed to send verification code",
        );
        setStage("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [stage, recoveryEmail, buildClient]);

  const verify = useCallback(async () => {
    if (!challengeId || !candidateToken || !otpTargetBundle) return;
    setStage("verifying");
    setError(null);
    // Set once the Hub has answered verify: the code is spent from then
    // on, whatever fails afterwards.
    let codeSpent = false;
    // Which wait a timeout came from. A Hub call can hit the SDK's own
    // deadline before ours, so the error alone doesn't say.
    let step: "keygen" | "verify" | "bootstrap" = "keygen";
    try {
      const client = await buildClient();
      log.info("email-session.verify.start", {
        accountId: account.id,
        challengeId,
      });
      const code = otp.trim();
      const { keyPair, publicKeyHex } = await withTimeout(
        createEmailSessionKey(),
        10_000,
        "keygen-timeout",
      );
      const encryptedOtpBundle = await encryptOtpCodeToBundle(code, otpTargetBundle, publicKeyHex);

      step = "verify";
      // The Hub sees the encrypted bundle, never the code. A stuck
      // upstream must not trap the user on "Verifying..." forever.
      const verifyRes = await withTimeout(
        client.verifyRecoveryEmailV2({
          challengeId,
          candidateToken,
          encryptedOtpBundle,
        }),
        30_000,
        "verify-timeout",
      );
      codeSpent = true;
      log.info("email-session.verify.complete", {
        accountId: account.id,
        organizationMatches: verifyRes.organizationId === account.organizationId,
      });
      if (verifyRes.organizationId !== account.organizationId) {
        throw new Error(
          "Verification returned a different wallet than the one " +
            "currently active. Please lock and use Recover via email.",
        );
      }
      const clientSignature = await signOtpLoginWithKeyPair({
        keyPair,
        verificationToken: verifyRes.verificationToken,
        sessionPublicKey: publicKeyHex,
      });
      const ttl = await walletSessions.emailSessionTtlSeconds();
      await withTimeout(
        client.openRecoveryEmailSessionV2({
          challengeId,
          candidateToken,
          verificationToken: verifyRes.verificationToken,
          publicKey: publicKeyHex,
          clientSignature,
          expirationSeconds: ttl,
        }),
        30_000,
        "verify-timeout",
      );
      step = "bootstrap";
      log.info("email-session.bootstrap.start", { accountId: account.id });
      await sessionManager.releaseForKeyRotation();
      const stamper = await installEmailSessionKey(keyPair);
      await withTimeout(
        walletSessions.openEmailSession({ stamper }),
        30_000,
        "bootstrap-timeout",
      );
      log.info("email-session.bootstrap.complete", { accountId: account.id });
      setStage("ready");
      onReady();
    } catch (e: any) {
      log.warn("email-session.unlock.failed", {
        accountId: account.id,
        message: e?.message,
      });
      const timedOut = isTimeoutError(e);
      const isKeygenTimeout = timedOut && step === "keygen";
      const isVerifyTimeout = timedOut && step === "verify";
      const isBootstrapTimeout = timedOut && step === "bootstrap";
      if (isVerifyTimeout || isSpentRecoveryChallenge(e)) {
        // The Hub may have spent the code (timeout) or says it did.
        // Typing it again can only 410.
        restartWithFreshChallenge(
          isVerifyTimeout
            ? "The verification request didn't come back in time. We're sending a new code; enter that one."
            : "That code was already used. We're sending a new one.",
        );
        return;
      }
      setError(
        isKeygenTimeout
          ? "Creating the local recovery key took too long. Lock the wallet and try again."
          : isBootstrapTimeout
            ? "The code was accepted, but opening the local signing session timed out. Lock the wallet and try again."
          : e?.message || "Invalid or expired code",
      );
      // After the Hub answered, the code is spent: going back to the
      // code screen would only lead to a 410. "error" offers Retry,
      // which starts with a fresh challenge.
      setStage(isBootstrapTimeout || codeSpent ? "error" : "otp");
    }
  }, [challengeId, candidateToken, otp, otpTargetBundle, account.id, account.organizationId, buildClient, onReady, restartWithFreshChallenge]);

  // Tick the resend cooldown down to zero.
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  useEffect(() => {
    if (retryCooldown <= 0) return;
    const t = setTimeout(() => setRetryCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [retryCooldown]);

  const retryInit = useCallback(() => {
    if (retryCooldown > 0) return;
    setEmptyCandidates(false);
    setError(null);
    setStage("init");
  }, [retryCooldown]);

  // Resend re-sends the OTP on the *existing* challenge instead of
  // re-running init. Re-initing would mint a fresh challengeId and
  // orphan the in-flight OTP, defeating the Hub's per-challenge send
  // cap + cooldown (see issue #57).
  const resend = useCallback(async () => {
    if (!challengeId || !candidateToken || resending || resendCooldown > 0) {
      return;
    }
    setResending(true);
    setError(null);
    try {
      const client = await buildClient();
      const started = await withTimeout(
        client.startRecoveryEmailOtpV2({
          challengeId,
          candidateToken,
          email: recoveryEmail,
        }),
        20_000,
        "resend-timeout",
      );
      if (started.otpEncryptionTargetBundle) {
        setOtpTargetBundle(started.otpEncryptionTargetBundle);
      }
      setEmailMasked(started.emailMasked || emailMasked);
      setOtp("");
      setResendCooldown(30);
    } catch (e: any) {
      if (isSpentRecoveryChallenge(e)) {
        // Resending on a consumed/expired challenge can never work.
        restartWithFreshChallenge("That code expired. We're sending a new one.");
        return;
      }
      // The Hub returns a neutral 429 when resends are too frequent or
      // exceed the cap; surface its message and keep the user on the
      // OTP screen rather than crashing.
      setError(
        isTimeoutError(e)
          ? "Couldn't reach the recovery server to resend. Check your connection and try again."
          : e?.message || "Failed to resend verification code",
      );
      setResendCooldown(30);
    } finally {
      setResending(false);
    }
  }, [
    challengeId,
    candidateToken,
    recoveryEmail,
    emailMasked,
    resending,
    resendCooldown,
    buildClient,
    restartWithFreshChallenge,
  ]);

  // Subheader is context-sensitive: showing "we just sent a code
  // to ." is worse than showing nothing, and outright wrong when
  // the account has no email on file.
  const subheader = noEmailOnFile
    ? "This wallet needs an email-based recovery to sign. Use the recovery flow below to attach one."
    : stage === "otp" || stage === "verifying"
      ? `Email wallets re-verify on every unlock. We just sent a 6-digit code to ${emailMasked || recoveryEmail}.`
      : "Email wallets re-verify on every unlock.";

  return (
    <div className="onboarding">
      <div className="onboarding-logo">
        <ArchIcon size={56} color="var(--color-brand)" label="Arch" />
      </div>
      <h1 className="onboarding-title">Verify by email</h1>
      <p className="onboarding-sub">{subheader}</p>

      {error && <ErrorBanner message={error} />}

      {stage === "init" && (
        <div style={{ marginTop: 12, width: "100%" }}>
          <div
            className="spinner"
            style={{ width: 32, height: 32, margin: "0 auto 16px" }}
          />
          {/* Even on the happy path the init call can take a few
              seconds (Hub OTP mint + email send). We surface a
              passive caption so the user isn't worried, plus an
              always-available "lock" escape so they're never stuck
              if the spinner stalls. */}
          <p
            style={{
              fontSize: 11,
              color: "var(--text-muted)",
              textAlign: "center",
              margin: "0 0 12px",
            }}
          >
            Sending code...
          </p>
          <button
            className="btn btn-link"
            type="button"
            onClick={onCancel}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
              width: "100%",
            }}
          >
            Cancel and lock wallet
          </button>
          <button
            className="btn btn-link"
            type="button"
            onClick={() => {
              setError(null);
              setConfirmingForget(true);
              setStage("error");
            }}
            style={{
              marginTop: 10,
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
              width: "100%",
            }}
          >
            Forget this wallet on this device
          </button>
        </div>
      )}

      {(stage === "otp" || stage === "verifying") && (
        <>
          <div style={{ marginBottom: 12, textAlign: "left", width: "100%" }}>
            <label className="input-label" htmlFor="session-otp">One-time code</label>
            <input
              id="session-otp"
              className="input"
              type="text"
              inputMode="numeric"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              placeholder="123456"
              maxLength={9}
              style={{ width: "100%", boxSizing: "border-box" }}
              autoComplete="one-time-code"
              autoFocus
            />
          </div>
          <button
            className="btn btn-primary btn-full"
            onClick={verify}
            disabled={stage === "verifying" || !otp}
          >
            {stage === "verifying" ? "Verifying..." : "Unlock signing"}
          </button>
          <button
            className="btn btn-link"
            type="button"
            onClick={resend}
            disabled={stage === "verifying" || resending || resendCooldown > 0}
            style={{
              marginTop: 8,
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor:
                stage === "verifying" || resending || resendCooldown > 0
                  ? "default"
                  : "pointer",
              fontSize: 12,
              textDecoration: "underline",
            }}
          >
            {resending
              ? "Resending..."
              : resendCooldown > 0
                ? `Resend code in ${resendCooldown}s`
                : "Resend code"}
          </button>
          <button
            className="btn btn-link"
            type="button"
            onClick={onCancel}
            style={{
              marginTop: 8,
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
            }}
          >
            Cancel and lock wallet
          </button>
        </>
      )}

      {stage === "error" && (
        <div style={{ width: "100%" }}>
          {/* Retry is hidden in the no-email case -- it would just
              hit the same precondition check and surface the same
              error. The recovery flow is the only real fix there. */}
          {!noEmailOnFile && (
            <button
              className="btn btn-secondary btn-full"
              onClick={retryInit}
              disabled={retryCooldown > 0}
              style={{ marginBottom: 8 }}
            >
              {retryCooldown > 0 ? `Retry in ${retryCooldown}s` : "Retry"}
            </button>
          )}
          {!emptyCandidates && (
            <button
              className="btn btn-primary btn-full"
              onClick={() => navigate("/recover")}
              style={{ marginBottom: 8 }}
            >
              Recover via email
            </button>
          )}

          {/* Switch-wallet only renders when there's at least one
              healthy peer to switch to. The picker stays compact --
              one row per peer, no labels beyond what the user picked
              at creation. */}
          {otherAccounts.length > 0 && onSwitchAccount && (
            <div
              style={{
                marginTop: 12,
                paddingTop: 12,
                borderTop: "1px solid var(--border-primary)",
              }}
            >
              <p
                style={{
                  fontSize: 11,
                  color: "var(--text-muted)",
                  margin: "0 0 6px",
                  textAlign: "left",
                }}
              >
                Or switch to another wallet on this device:
              </p>
              {otherAccounts.map((acct) => (
                <button
                  key={acct.id}
                  type="button"
                  className="btn btn-secondary btn-full"
                  onClick={() => onSwitchAccount(acct.id)}
                  style={{ marginBottom: 4, textAlign: "left" }}
                  title={`Use "${acct.label}" instead`}
                >
                  {acct.label}{" "}
                  <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                    ({acct.authMethod})
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Destructive escape hatch -- local-only forget. We gate
              behind a confirm step because the user has no easy way
              to "un-forget"; if they actually need this wallet they
              must come back via Recover. */}
          <div
            style={{
              marginTop: 16,
              paddingTop: 12,
              borderTop: "1px solid var(--border-primary)",
            }}
          >
            {!confirmingForget ? (
              <button
                type="button"
                className="btn btn-link"
                onClick={() => setConfirmingForget(true)}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: 12,
                  textDecoration: "underline",
                  width: "100%",
                }}
              >
                Forget this wallet on this device
              </button>
            ) : (
              <>
                <p
                  style={{
                    fontSize: 11,
                    color: "var(--text-muted)",
                    margin: "0 0 8px",
                    lineHeight: 1.4,
                  }}
                >
                  This removes the wallet from this device only. Your
                  funds stay where they are -- you can restore the
                  wallet later via Recover. Continue?
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-full"
                  onClick={forgetCurrentAccount}
                  disabled={forgetting}
                  style={{ marginBottom: 4 }}
                >
                  {forgetting ? "Forgetting..." : "Yes, forget this wallet"}
                </button>
                <button
                  type="button"
                  className="btn btn-link"
                  onClick={() => setConfirmingForget(false)}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    fontSize: 12,
                    textDecoration: "underline",
                    width: "100%",
                  }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>

          <button
            className="btn btn-link"
            type="button"
            onClick={onCancel}
            style={{
              marginTop: 8,
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
              width: "100%",
            }}
          >
            Lock wallet
          </button>
        </div>
      )}
    </div>
  );
}
