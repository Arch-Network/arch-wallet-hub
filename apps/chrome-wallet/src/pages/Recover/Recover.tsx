/**
 * Email-OTP recovery flow.
 *
 * Entry points (all land here):
 *
 *   - Settings -> "Recover via email" on an existing wallet sends
 *     ?externalUserId=<active>. We pre-fill the user's email if
 *     unlocked state has it on file, the Hub returns exactly one
 *     candidate, and the wallet-pick step is skipped.
 *
 *   - Unlock screen -> "Recover via email" (forgot password) drops
 *     the user here with no params. The user types an email, the
 *     Hub returns 0..N candidates, the user picks one, and we
 *     rebind the local install id to the recovered externalUserId
 *     once recovery completes.
 *
 *   - Fresh-device recovery: same path as "forgot password" -- the
 *     install id is regenerated locally on first run so the user
 *     also has no externalUserId in the URL.
 *
 * Flow (branches on the verify response's authMethod):
 *
 *   email -> otp -> (account-pick if >1 candidate) -> password ->
 *     [authMethod === "passkey":
 *        WebAuthn create -> CREATE_AUTHENTICATORS_V2 stamped with
 *        the OTP_LOGIN_V2 session key -> store the wallet
 *      authMethod === "email":
 *        store the wallet -> openEmailSession with the IndexedDB
 *        key OTP_LOGIN_V2 already registered]
 *     -> done
 *
 * Storing the wallet depends on the keystore on this device:
 *
 *   - unlocked (Settings, SessionBootstrapper): the wallet is put back
 *     into the existing state with walletStore.recoverAccount. Other
 *     wallets, contacts, sites, settings and the password are kept, so
 *     the "password" step asks for no password.
 *   - none (fresh device): a new keystore is sealed under a new password.
 *   - locked (forgot password): the keystore can't be read, so a new
 *     one replaces it, removing the other wallets on this device. The
 *     screen says so and offers to unlock instead.
 *
 * Security notes:
 *
 *   - The email code never crosses the wire in plaintext. The client
 *     encrypts it to the INIT_OTP_V3 target, and OTP_LOGIN_V2 returns
 *     a session bound to a key this page generated. Passkey enrollment
 *     stamps CREATE_AUTHENTICATORS_V2 with that key.
 *
 *   - Without an unlocked keystore we require a fresh password and
 *     walletStore.completeOnboarding seals a new keystore, replacing
 *     a locked one. The password is never written
 *     to the recovery checkpoint. The session key is, so a window
 *     that still closes while the user copies a password reopens on
 *     this step instead of asking for a code Turnkey already spent.
 *
 *   - A user who hits this screen with no externalUserId is in the
 *     fresh-device or forgot-password case. After completeOnboarding
 *     we call walletStore.setInstallId so subsequent Hub calls map
 *     to the recovered account. With an unlocked keystore that holds
 *     Hub-bound wallets the install id is kept, and verify is pinned to
 *     it, so a wallet of a different Hub user is refused before the
 *     code is spent instead of orphaning the wallets already here.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  WalletHubError,
  type RecoveryEmailCandidate,
} from "@arch-network/wallet-hub-sdk";
import { encryptOtpCodeToBundle } from "@turnkey/crypto";
import { TurnkeyClient } from "@turnkey/http";
import { ApiKeyStamper } from "@turnkey/api-key-stamper";
import { walletStore } from "../../state/wallet-store";
import { TimeoutError, withTimeout } from "../../utils/timeout";
import { keystoreStatus, scorePasswordStrength } from "../../crypto/keystore-public";
import { createStandaloneHubClient, deriveArchAccountAddress } from "../../utils/sdk";
import { generateRecoveryKeypair } from "../../crypto/turnkey-bundle";
import { sessionManager } from "../../session/SessionManager";
import { walletSessions } from "../../session/wallet-sessions";
import {
  createEmailSessionKey,
  installEmailSessionKey,
  loadEmailSessionKey,
  signOtpLoginWithApiKey,
  signOtpLoginWithKeyPair,
} from "../../session/bootstrap-email";
import {
  clearRecoverySession,
  isSpentRecoveryChallenge,
  loadRecoverySession,
  saveRecoverySession,
} from "../../state/recovery-session";
import { isWatchAccount, type WalletAccount } from "../../state/types";
import { createArchPasskey } from "../../session/passkey-hosted";
import { passkeyUserName } from "../../session/passkey-webauthn";
import { resolveRecoveredHubResourceId } from "../../utils/hub-resource";
import ErrorBanner from "../../components/ErrorBanner";
import ArchIcon from "../../components/ArchIcon";

type Step = "email" | "otp" | "pick" | "password" | "done";

/**
 * What finishing recovery does to this device's keystore:
 *   fresh    -- none exists; seal a new one.
 *   unlocked -- add the wallet to it, keeping everything else.
 *   locked   -- it can't be read; a new one replaces it.
 */
type KeystoreMode = "fresh" | "unlocked" | "locked";

async function readKeystoreMode(): Promise<KeystoreMode> {
  if ((await keystoreStatus.getMigrationStatus()).kind !== "sealed") return "fresh";
  return (await walletStore.isUnlocked()) ? "unlocked" : "locked";
}

/**
 * The install id the recovered wallet has to belong to, or null when
 * any Hub user will do. An unlocked keystore holding wallets bound to
 * this install's Hub user can't take a wallet of another user:
 * rebinding the install id would cut those wallets off.
 */
async function hubUserToKeep(mode: KeystoreMode): Promise<string | null> {
  if (mode !== "unlocked") return null;
  const state = await walletStore.getState();
  // A wallet with its own Hub user doesn't depend on the install id.
  if (!state.accounts.some((a) => !isWatchAccount(a) && !a.hubUserId)) return null;
  return walletStore.getInstallId();
}

/** Whether `externalUserId` is the own Hub user of a wallet already here, so the install id can stay as it is. */
async function belongsToAccountHere(mode: KeystoreMode, externalUserId: string | null): Promise<boolean> {
  if (mode !== "unlocked" || !externalUserId) return false;
  return (await walletStore.getState()).accounts.some((a) => a.hubUserId === externalUserId);
}

const DIFFERENT_HUB_USER_MESSAGE =
  "This wallet belongs to a different Arch account than the wallets already on this device, so it can't be added here. Recover it in a browser profile that doesn't have a wallet yet.";

/** The Hub's verify refusal when the pinned externalUserId doesn't own the wallet. */
function isDifferentHubUserError(e: unknown): boolean {
  return (
    e instanceof WalletHubError &&
    e.status === 400 &&
    /externalUserId does not match candidate/i.test(e.message)
  );
}

interface RecoverProps {
  onRecovered: () => void;
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <div style={{ width: "100%", display: "flex", justifyContent: "flex-start" }}>
      <button
        type="button"
        onClick={onClick}
        title="Back to unlock"
        aria-label="Back to unlock"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          background: "transparent",
          border: "1px solid var(--border-primary)",
          color: "var(--text-secondary)",
          padding: "6px 10px",
          borderRadius: 6,
          fontSize: 12,
          cursor: "pointer",
        }}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="15 18 9 12 15 6" />
        </svg>
        Back
      </button>
    </div>
  );
}

function candidateAuthLabel(candidate: RecoveryEmailCandidate): string {
  return candidate.authMethod === "email" ? "Email wallet" : "Passkey wallet";
}

function candidateAddressLabel(candidate: RecoveryEmailCandidate): string {
  if (candidate.defaultAddress) {
    return candidate.defaultAddress.length > 18
      ? `${candidate.defaultAddress.slice(0, 10)}...${candidate.defaultAddress.slice(-6)}`
      : candidate.defaultAddress;
  }
  return candidate.addressMasked || "Address unavailable";
}

function candidateCreatedLabel(candidate: RecoveryEmailCandidate): string {
  if (!candidate.createdAt) return "Created date unavailable";
  const date = new Date(candidate.createdAt);
  if (Number.isNaN(date.getTime())) return "Created date unavailable";
  return `Created ${date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForTurnkeyActivity(
  client: TurnkeyClient,
  organizationId: string,
  activityId: string,
): Promise<void> {
  const maxAttempts = 60;
  const delayMs = 500;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const res = await client.getActivity({ organizationId, activityId });
    const activity = res.activity;
    if (activity.status === "ACTIVITY_STATUS_COMPLETED") return;
    if (
      activity.status === "ACTIVITY_STATUS_FAILED" ||
      activity.status === "ACTIVITY_STATUS_REJECTED" ||
      activity.status === "ACTIVITY_STATUS_CONSENSUS_NEEDED"
    ) {
      throw new Error(`Turnkey recovery passkey registration failed: ${activity.status}`);
    }
    await sleep(delayMs);
  }

  throw new TimeoutError("Timed out waiting for Turnkey to register the recovery passkey");
}

export default function Recover({ onRecovered }: RecoverProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const pinnedExternalUserId = searchParams.get("externalUserId") ?? null;
  const pinnedResourceId = searchParams.get("resourceId") ?? null;

  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<RecoveryEmailCandidate[]>([]);
  const [pickedToken, setPickedToken] = useState<string | null>(null);
  // INIT_OTP_V3 target for the code the user is about to type. A
  // resend replaces it; the previous target cannot encrypt the new code.
  const [otpTargetBundle, setOtpTargetBundle] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<
    | {
        session: string;
        sessionPublicKeyHex: string;
        sessionPrivateKeyHex: string | null;
        organizationId: string;
        rootUserId: string | null;
        walletId: string | null;
        /** Hub resource primary key. Older hubs omit it. */
        resourceId: string | null;
        defaultAddress: string | null;
        defaultPublicKeyHex: string | null;
        externalUserId: string | null;
        authMethod: "passkey" | "email";
      }
    | null
  >(null);
  const [emailMasked, setEmailMasked] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  // Courtesy throttle for the OTP-step resend. The Hub owns the real
  // per-challenge cooldown/cap; this just stops the user spamming it.
  const [resendCooldown, setResendCooldown] = useState(0);
  // null until read. Decides whether finishing adds the wallet to the
  // unlocked keystore or seals a new one (see KeystoreMode).
  const [keystoreMode, setKeystoreMode] = useState<KeystoreMode | null>(null);
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readKeystoreMode()
      .then((mode) => {
        if (!cancelled) setKeystoreMode(mode);
      })
      .catch(() => {
        // Can't tell: treat it like a locked keystore so the screen
        // asks for a password and warns before replacing anything.
        if (!cancelled) setKeystoreMode("locked");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unlockExisting = useCallback(async () => {
    // Never while recovery is finishing: it has already chosen between
    // adding to this keystore and replacing it.
    if (!unlockPassword || unlocking || loading) return;
    setUnlocking(true);
    setError(null);
    try {
      await walletStore.unlock(unlockPassword);
      setUnlockPassword("");
      setKeystoreMode(await readKeystoreMode());
    } catch (e: any) {
      setError(
        e?.name === "WrongPasswordError"
          ? "Incorrect password"
          : e?.message || "Failed to unlock",
      );
    } finally {
      setUnlocking(false);
    }
  }, [unlockPassword, unlocking, loading]);

  // Case (a) bootstrap: if the URL carries an externalUserId, try to
  // pre-fill the email from a previously-recorded recovery email on
  // the active account. The store may be locked, in which case we
  // silently fall back to the email step.
  useEffect(() => {
    if (!pinnedExternalUserId) return;
    (async () => {
      try {
        const account = await walletStore.getActiveAccount();
        if (account?.recoveryEmail) setEmail(account.recoveryEmail);
      } catch {
        // Locked store; user will type it in.
      }
    })();
  }, [pinnedExternalUserId]);

  // Resume when the window closed mid-recovery. OTP and wallet-pick
  // come back as they were. A verified password step comes back as
  // the password form — the code is already spent, so restoring OTP
  // would 410. The restoreAttempted ref protects against a late load
  // clobbering something the user has started typing.
  const restoreAttempted = useRef(false);
  useEffect(() => {
    if (restoreAttempted.current) return;
    restoreAttempted.current = true;
    (async () => {
      const checkpoint = await loadRecoverySession();
      if (!checkpoint) return;
      // If the URL also pins an externalUserId, make sure it matches.
      // Otherwise the user navigated here via a different entry point
      // and we shouldn't auto-resume someone else's flow.
      if (
        (pinnedExternalUserId &&
          checkpoint.pinnedExternalUserId &&
          pinnedExternalUserId !== checkpoint.pinnedExternalUserId) ||
        (pinnedResourceId &&
          checkpoint.pinnedResourceId &&
          pinnedResourceId !== checkpoint.pinnedResourceId)
      ) {
        await clearRecoverySession();
        return;
      }
      if (checkpoint.email) setEmail(checkpoint.email);
      if (checkpoint.challengeId) setChallengeId(checkpoint.challengeId);
      if (checkpoint.candidates?.length) setCandidates(checkpoint.candidates);
      if (checkpoint.emailMasked) setEmailMasked(checkpoint.emailMasked);
      if (checkpoint.pickedToken) setPickedToken(checkpoint.pickedToken);
      if (checkpoint.otpEncryptionTargetBundle) {
        setOtpTargetBundle(checkpoint.otpEncryptionTargetBundle);
      }
      if (checkpoint.step === "password" && checkpoint.verified) {
        const verified = checkpoint.verified;
        setVerifyResult({
          session: verified.session,
          sessionPublicKeyHex: verified.sessionPublicKeyHex,
          sessionPrivateKeyHex: verified.sessionPrivateKeyHex,
          organizationId: verified.organizationId,
          rootUserId: verified.rootUserId,
          walletId: verified.walletId,
          resourceId: verified.resourceId,
          defaultAddress: verified.defaultAddress,
          defaultPublicKeyHex: verified.defaultPublicKeyHex,
          externalUserId: verified.externalUserId,
          authMethod: verified.authMethod,
        });
        setStep("password");
        return;
      }
      if (checkpoint.step === "otp" || checkpoint.step === "pick") {
        if (checkpoint.candidates?.length) {
          setStep(checkpoint.step);
        } else {
          await clearRecoverySession();
        }
      }
    })();
  }, [pinnedExternalUserId, pinnedResourceId]);

  // Persist the in-flight checkpoint whenever the resumable surface
  // changes. Nothing to resume at email or done. The password the
  // user is typing is not included. Writes are ordered inside
  // saveRecoverySession so a slow OTP save cannot clobber this.
  useEffect(() => {
    if (step === "password") {
      if (!verifyResult) return;
      void saveRecoverySession({
        step,
        email,
        challengeId,
        candidates,
        emailMasked,
        pickedToken,
        pinnedExternalUserId,
        pinnedResourceId,
        otpEncryptionTargetBundle: otpTargetBundle,
        verified: {
          session: verifyResult.session,
          sessionPublicKeyHex: verifyResult.sessionPublicKeyHex,
          sessionPrivateKeyHex: verifyResult.sessionPrivateKeyHex,
          organizationId: verifyResult.organizationId,
          rootUserId: verifyResult.rootUserId,
          walletId: verifyResult.walletId,
          resourceId: verifyResult.resourceId,
          defaultAddress: verifyResult.defaultAddress,
          defaultPublicKeyHex: verifyResult.defaultPublicKeyHex,
          externalUserId: verifyResult.externalUserId,
          authMethod: verifyResult.authMethod,
        },
      });
      return;
    }
    if (step !== "otp" && step !== "pick") return;
    if (!challengeId) return;
    if (candidates.length === 0) return;
    void saveRecoverySession({
      step,
      email,
      challengeId,
      candidates,
      emailMasked,
      pickedToken,
      pinnedExternalUserId,
      pinnedResourceId,
      otpEncryptionTargetBundle: otpTargetBundle,
    });
  }, [step, email, challengeId, candidates, emailMasked, pickedToken, pinnedExternalUserId, pinnedResourceId, otpTargetBundle, verifyResult]);

  const buildClient = useCallback(async () => {
    const { client } = await createStandaloneHubClient(
      "Missing Wallet Hub API key. Set WXT_HUB_API_KEY_DEV in apps/chrome-wallet/.env.local and rebuild.",
    );
    return client;
  }, []);

  const abandonSpentChallenge = useCallback(async () => {
    await clearRecoverySession();
    setChallengeId(null);
    setCandidates([]);
    setPickedToken(null);
    setOtp("");
    setVerifyResult(null);
    setOtpTargetBundle(null);
    setEmailMasked("");
    setStep("email");
    setError(
      "That code was already used. Request a new one. Your email is still filled in.",
    );
  }, []);

  const startOtpForCandidate = useCallback(async (
    selectedChallengeId: string,
    candidateToken: string,
  ) => {
    setLoading(true);
    setError(null);
    try {
      const client = await buildClient();
      const res = await client.startRecoveryEmailOtpV2({
        challengeId: selectedChallengeId,
        candidateToken,
        email: email.trim(),
      });
      if (!res.otpEncryptionTargetBundle) {
        throw new Error("The recovery server did not return an encryption target. Update the wallet and try again.");
      }
      setOtpTargetBundle(res.otpEncryptionTargetBundle);
      if (res.emailMasked) setEmailMasked(res.emailMasked);
      setChallengeId(selectedChallengeId);
      setPickedToken(candidateToken);
      setOtp("");
      setStep("otp");
    } catch (e: any) {
      if (isSpentRecoveryChallenge(e)) {
        await abandonSpentChallenge();
        return;
      }
      setError(e?.message || "Failed to send verification code");
    } finally {
      setLoading(false);
    }
  }, [buildClient, email, abandonSpentChallenge]);

  // Tick the resend cooldown down to zero.
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  // Resend on the OTP step re-sends the code on the *existing*
  // challenge (same candidate) instead of re-running init, which would
  // mint a fresh challengeId and orphan the in-flight OTP (issue #57).
  const resendOtp = useCallback(async () => {
    if (!challengeId || !pickedToken || resending || resendCooldown > 0) {
      return;
    }
    setResending(true);
    setError(null);
    try {
      const client = await buildClient();
      const res = await client.startRecoveryEmailOtpV2({
        challengeId,
        candidateToken: pickedToken,
        email: email.trim(),
      });
      if (res.otpEncryptionTargetBundle) setOtpTargetBundle(res.otpEncryptionTargetBundle);
      if (res.emailMasked) setEmailMasked(res.emailMasked);
      setOtp("");
      setResendCooldown(30);
    } catch (e: any) {
      if (isSpentRecoveryChallenge(e)) {
        await abandonSpentChallenge();
        return;
      }
      // Neutral 429 from the Hub when resends are too frequent / over
      // the cap: surface the message and keep the user on the OTP step.
      setError(e?.message || "Failed to resend verification code");
      setResendCooldown(30);
    } finally {
      setResending(false);
    }
  }, [challengeId, pickedToken, email, resending, resendCooldown, buildClient, abandonSpentChallenge]);

  const initOtp = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const client = await buildClient();
      const res = await client.initRecoveryEmail({ email: email.trim() });
      if (res.candidates.length === 0) {
        setChallengeId(null);
        setCandidates([]);
        setPickedToken(null);
        setEmailMasked(res.emailMasked);
        await clearRecoverySession();
        setError(
          "No verifiable wallets came back for that email yet. Check the spelling, wait if you've retried several times, or try a different email.",
        );
        setStep("email");
        return;
      }
      setChallengeId(res.challengeId);
      setCandidates(res.candidates);
      setEmailMasked(res.emailMasked);
      setPickedToken(null);
      const pinnedCandidate = pinnedResourceId
        ? res.candidates.find((c) => c.resourceId === pinnedResourceId)
        : null;
      if (pinnedResourceId && !pinnedCandidate) {
        setError("This email has wallet(s), but none match the active wallet.");
        setStep("email");
        return;
      }
      if (pinnedCandidate || res.candidates.length === 1) {
        await startOtpForCandidate(
          res.challengeId,
          (pinnedCandidate ?? res.candidates[0]!).candidateToken,
        );
      } else {
        setStep("pick");
      }
    } catch (e: any) {
      setError(e?.message || "Failed to send recovery email");
    } finally {
      setLoading(false);
    }
  }, [email, buildClient, startOtpForCandidate, pinnedResourceId]);

  const verifyOtp = useCallback(async () => {
    if (!challengeId) return;
    // Decide which candidate to verify against. Single-candidate or
    // pinned-externalUserId flows skip the picker; otherwise the user
    // must pick first.
    let token = pickedToken;
    if (!token) {
      if (candidates.length === 0) {
        setError("No wallets found for that email.");
        return;
      }
      if (candidates.length === 1) {
        token = candidates[0]!.candidateToken;
      } else {
        // Defer to the picker step.
        setStep("pick");
        return;
      }
    }
    if (!otpTargetBundle) {
      setError("That code can't be checked anymore. Request a new one.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const client = await buildClient();
      const code = otp.trim();
      const picked = candidates.find((c) => c.candidateToken === token);
      const authMethod = picked?.authMethod === "email" ? "email" : "passkey";
      // The Hub checks externalUserId before spending the code, so a
      // wallet that can't join the unlocked keystore is refused while
      // the code is still good.
      const boundExternalUserId =
        pinnedExternalUserId ??
        (await hubUserToKeep(keystoreMode ?? (await readKeystoreMode())));
      const externalUser = boundExternalUserId ? { externalUserId: boundExternalUserId } : {};
      let publicKeyHex: string;
      let sessionPrivateKeyHex: string | null;
      let encryptedOtpBundle: string;
      let emailKeyPair: CryptoKeyPair | null = null;
      let sign: (verificationToken: string) => Promise<Awaited<ReturnType<typeof signOtpLoginWithApiKey>>>;
      let expirationSeconds: number;
      if (authMethod === "email") {
        const minted = await createEmailSessionKey();
        emailKeyPair = minted.keyPair;
        publicKeyHex = minted.publicKeyHex;
        sessionPrivateKeyHex = null;
        encryptedOtpBundle = await encryptOtpCodeToBundle(code, otpTargetBundle, publicKeyHex);
        expirationSeconds = 3600;
        sign = (verificationToken) =>
          signOtpLoginWithKeyPair({
            keyPair: minted.keyPair,
            verificationToken,
            sessionPublicKey: publicKeyHex,
          });
      } else {
        const keypair = await generateRecoveryKeypair();
        publicKeyHex = keypair.publicKeyHex;
        sessionPrivateKeyHex = keypair.privateKeyHex;
        encryptedOtpBundle = await encryptOtpCodeToBundle(code, otpTargetBundle, publicKeyHex);
        expirationSeconds = 900;
        sign = (verificationToken) =>
          signOtpLoginWithApiKey({
            privateKeyHex: keypair.privateKeyHex,
            publicKeyHex,
            verificationToken,
          });
      }
      const res = await client.verifyRecoveryEmailV2({
        challengeId,
        candidateToken: token,
        encryptedOtpBundle,
        ...externalUser,
      });
      if (res.authMethod !== authMethod) {
        throw new Error("This wallet's sign-in method changed. Request a new code.");
      }
      const clientSignature = await sign(res.verificationToken);
      const opened = await client.openRecoveryEmailSessionV2({
        challengeId,
        candidateToken: token,
        verificationToken: res.verificationToken,
        publicKey: publicKeyHex,
        clientSignature,
        expirationSeconds,
      });
      if (emailKeyPair) {
        // Only now replace the device's signing key. A rejected code
        // left the previous IndexedDB key alone.
        await sessionManager.releaseForKeyRotation();
        await installEmailSessionKey(emailKeyPair);
      }
      const verified = {
        session: opened.session,
        sessionPublicKeyHex: publicKeyHex,
        sessionPrivateKeyHex,
        organizationId: opened.organizationId,
        rootUserId: opened.rootUserId,
        walletId: opened.walletId,
        resourceId: opened.resourceId ?? null,
        defaultAddress: opened.defaultAddress,
        defaultPublicKeyHex: opened.defaultPublicKeyHex,
        externalUserId: opened.externalUserId,
        authMethod: opened.authMethod,
      };
      // Write the checkpoint before showing the password step. If the
      // window still closes, the OTP effect must not be the last thing stored.
      await saveRecoverySession({
        step: "password",
        email,
        challengeId,
        candidates,
        emailMasked,
        pickedToken: token,
        pinnedExternalUserId,
        pinnedResourceId,
        otpEncryptionTargetBundle: otpTargetBundle,
        verified,
      });
      setVerifyResult(verified);
      setStep("password");
    } catch (e: any) {
      if (isSpentRecoveryChallenge(e)) {
        await abandonSpentChallenge();
        return;
      }
      if (isDifferentHubUserError(e)) {
        setError(DIFFERENT_HUB_USER_MESSAGE);
        return;
      }
      setError(e?.message || "Invalid or expired code");
    } finally {
      setLoading(false);
    }
  }, [challengeId, otp, otpTargetBundle, pickedToken, candidates, pinnedExternalUserId, pinnedResourceId, email, emailMasked, buildClient, abandonSpentChallenge, keystoreMode]);

  const completeRecovery = useCallback(async () => {
    if (!verifyResult || unlocking) return;
    // Re-read: the wallet may have auto-locked (or been unlocked
    // elsewhere) since this screen decided what to show.
    const mode = await readKeystoreMode().catch(() => "locked" as const);
    if (mode !== keystoreMode) {
      setKeystoreMode(mode);
      setError(
        mode === "locked"
          ? "Your wallet locked while you were recovering. Unlock it below to keep your other wallets, or set a new password to replace them."
          : "Your wallet changed while you were recovering. Check the details below and try again.",
      );
      return;
    }
    const addToExisting = mode === "unlocked";
    if (!addToExisting) {
      if (password.length < 8) {
        setError("Password must be at least 8 characters");
        return;
      }
      if (password !== confirm) {
        setError("Passwords do not match");
        return;
      }
    }
    setLoading(true);
    setError(null);
    setStatusMessage(
      verifyResult.authMethod === "passkey" ? "Preparing your passkey..." : "Saving wallet on this device...",
    );
    try {
      const ownHubUser = await belongsToAccountHere(mode, verifyResult.externalUserId);
      const keepHubUser = ownHubUser ? null : await hubUserToKeep(mode);
      if (
        keepHubUser &&
        verifyResult.externalUserId &&
        verifyResult.externalUserId !== keepHubUser
      ) {
        throw new Error(DIFFERENT_HUB_USER_MESSAGE);
      }
      const displayName =
        verifyResult.defaultAddress
          ? `Recovered ${verifyResult.defaultAddress.slice(-6)}`
          : "Recovered wallet";
      // Hub session and signing look this up as a resource primary key.
      // Turnkey's wallet id is a different column and 400s with
      // InvalidResource.
      const resourceId = await resolveRecoveredHubResourceId({
        resourceId: verifyResult.resourceId,
        walletId: verifyResult.walletId,
        organizationId: verifyResult.organizationId,
        publicKeyHex: verifyResult.defaultPublicKeyHex,
        externalUserId: verifyResult.externalUserId,
      });
      const baseAccount: WalletAccount = {
        id: resourceId,
        label: displayName,
        btcAddress: verifyResult.defaultAddress ?? "",
        publicKeyHex: verifyResult.defaultPublicKeyHex ?? "",
        archAddress: verifyResult.defaultPublicKeyHex
          ? deriveArchAccountAddress(verifyResult.defaultPublicKeyHex)
          : undefined,
        kind: "turnkey",
        turnkeyResourceId: resourceId,
        organizationId: verifyResult.organizationId,
        authMethod: verifyResult.authMethod,
        recoveryEmail: email.trim() || undefined,
        ...(ownHubUser && verifyResult.externalUserId ? { hubUserId: verifyResult.externalUserId } : {}),
        createdAt: Date.now(),
      };

      if (verifyResult.authMethod === "passkey") {
        // Passkey wallets: mint a fresh WebAuthn credential on this
        // device and attach it to the sub-org's root user. The stamp
        // is the OTP_LOGIN_V2 session key, not a decrypted bundle.
        if (!verifyResult.rootUserId || !verifyResult.sessionPrivateKeyHex) {
          throw new Error("Recovery target missing root user id; please retry.");
        }
        const client = await buildClient();
        const config = await client.getTurnkeyConfig();

        setStatusMessage("Follow the passkey prompt.");
        const passkey = await withTimeout(
          createArchPasskey({
            apiBaseUrl: config.apiBaseUrl,
            organizationId: verifyResult.organizationId,
            userName: passkeyUserName(displayName),
            displayName,
          }),
          180_000,
          "Creating passkey timed out",
        );

        setStatusMessage("Registering new passkey with Turnkey...");
        const stamper = new ApiKeyStamper({
          apiPublicKey: verifyResult.sessionPublicKeyHex,
          apiPrivateKey: verifyResult.sessionPrivateKeyHex,
        });
        const tkHttp = new TurnkeyClient(
          { baseUrl: config.apiBaseUrl },
          stamper,
        );
        const createRes: any = await (tkHttp as any).createAuthenticators({
          type: "ACTIVITY_TYPE_CREATE_AUTHENTICATORS_V2",
          timestampMs: String(Date.now()),
          organizationId: verifyResult.organizationId,
          parameters: {
            userId: verifyResult.rootUserId,
            authenticators: [
              {
                authenticatorName: `Recovery passkey ${new Date()
                  .toISOString()
                  .slice(0, 16)}`,
                challenge: passkey.encodedChallenge,
                attestation: passkey.attestation,
              },
            ],
          },
        });
        const activityId = createRes?.activity?.id;
        if (!activityId) {
          throw new Error("Turnkey did not return a passkey registration activity id");
        }

        setStatusMessage("Confirming passkey registration...");
        await waitForTurnkeyActivity(
          tkHttp,
          verifyResult.organizationId,
          activityId,
        );
        baseAccount.passkeyCredentialId = passkey.attestation.credentialId;
      }

      // Common tail: store the account (into the unlocked keystore,
      // or a new one), rebind installId. For passkey wallets the next
      // unlock will open a session via WebAuthn; for email wallets the
      // IndexedDB key is already registered, so adopt it and spare the
      // user another code.
      setStatusMessage("Saving wallet on this device...");
      // Last check before writing: the keystore may have been unlocked
      // or locked during the passkey ceremony. Never replace a keystore
      // that is now unlocked, and never add to one that is now locked.
      const finalMode = await readKeystoreMode();
      if (finalMode !== mode) setKeystoreMode(finalMode);
      if (finalMode === "unlocked") {
        const keepNow = ownHubUser ? null : await hubUserToKeep(finalMode);
        if (keepNow && verifyResult.externalUserId && verifyResult.externalUserId !== keepNow) {
          throw new Error(DIFFERENT_HUB_USER_MESSAGE);
        }
        if (verifyResult.externalUserId && !keepNow && !ownHubUser) {
          await walletStore.setInstallId(verifyResult.externalUserId);
        }
        await walletStore.recoverAccount(baseAccount);
      } else if (addToExisting) {
        // Locked (or gone) since the user chose to keep it; no password
        // was asked for, so there is nothing to seal with.
        throw new Error(
          "Your wallet locked while you were recovering. Unlock it above to keep your other wallets, or set a new password, then try again.",
        );
      } else {
        if (verifyResult.externalUserId) {
          await walletStore.setInstallId(verifyResult.externalUserId);
        }
        await walletStore.completeOnboarding(password, baseAccount);
      }

      if (verifyResult.authMethod === "email") {
        try {
          const stamper = await loadEmailSessionKey(verifyResult.sessionPublicKeyHex);
          await walletSessions.openEmailSession({ stamper });
        } catch (e) {
          // Non-fatal: the session bootstrapper will pick this up
          // on the next route render and re-init OTP.
          console.warn("Initial email session bootstrap failed", e);
        }
      }

      setStatusMessage(null);
      setStep("done");
      // Flow finished -- drop the checkpoint so the next popup open
      // doesn't bounce the user back into recovery.
      void clearRecoverySession();
      onRecovered();
      setTimeout(() => navigate("/"), 1500);
    } catch (e: any) {
      setError(e?.message || "Failed to finalize recovery");
      setStatusMessage(null);
    } finally {
      setLoading(false);
    }
  }, [
    verifyResult,
    password,
    confirm,
    email,
    buildClient,
    navigate,
    onRecovered,
    keystoreMode,
    unlocking,
  ]);

  const otpHint = useMemo(() => {
    if (!emailMasked) return null;
    return (
      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
        If a wallet exists for {emailMasked}, you'll receive a 6-digit code.
      </div>
    );
  }, [emailMasked]);

  if (step === "done") {
    return (
      <div className="onboarding">
        <div className="onboarding-logo">
          <ArchIcon size={56} color="var(--color-brand)" label="Arch" />
        </div>
        <h1 className="onboarding-title">Recovery complete</h1>
        <p className="onboarding-sub">
          A new passkey is attached. Reopening the wallet...
        </p>
      </div>
    );
  }

  return (
    <div className="onboarding">
      <BackButton
        onClick={() => {
          // Explicit exit from recovery -- discard the checkpoint so
          // we don't yank the user back here on the next popup open.
          void clearRecoverySession();
          navigate("/");
        }}
      />

      <div className="onboarding-logo">
        <ArchIcon size={56} color="var(--color-brand)" label="Arch" />
      </div>
      <h1 className="onboarding-title">Recover wallet</h1>
      <p className="onboarding-sub">
        {pinnedExternalUserId
          ? "Replace this device's passkey using your recovery email."
          : "Enter the email you used at sign-up to find your wallet."}
      </p>

      {error && <ErrorBanner message={error} />}
      {keystoreMode === "locked" && (step === "email" || step === "password") && (
        <div
          role="note"
          style={{
            width: "100%",
            boxSizing: "border-box",
            textAlign: "left",
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--text-secondary)",
            border: "1px solid var(--border-primary)",
            borderRadius: 8,
            padding: "10px 12px",
            marginBottom: 12,
          }}
        >
          <strong style={{ color: "var(--text-primary)" }}>
            This device already has a locked wallet.
          </strong>{" "}
          Recovering without unlocking replaces it: every other wallet,
          contact and connected site on this device will be removed.
          Remember your password? Unlock first to keep them.
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input
              className="input"
              type="password"
              aria-label="Current wallet password"
              value={unlockPassword}
              onChange={(e) => setUnlockPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !loading) void unlockExisting();
              }}
              placeholder="Current password"
              autoComplete="current-password"
              style={{ flex: 1, minWidth: 0, boxSizing: "border-box" }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void unlockExisting()}
              disabled={!unlockPassword || unlocking || loading}
            >
              {unlocking ? "Unlocking..." : "Unlock"}
            </button>
          </div>
        </div>
      )}
      {statusMessage && (
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {statusMessage}
        </div>
      )}

      {step === "email" && (
        <>
          <div style={{ marginBottom: 12, textAlign: "left", width: "100%" }}>
            <label className="input-label" htmlFor="recover-email">Email</label>
            <input
              id="recover-email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              style={{ width: "100%", boxSizing: "border-box" }}
              autoComplete="email"
            />
          </div>
          <button
            className="btn btn-primary btn-full"
            onClick={initOtp}
            disabled={loading || !email}
          >
            {loading ? "Sending..." : "Send code"}
          </button>
        </>
      )}

      {step === "otp" && (
        <>
          {otpHint}
          {candidates.length === 0 ? (
            <div
              style={{
                fontSize: 11,
                color: "var(--text-muted)",
                marginBottom: 8,
                lineHeight: 1.5,
              }}
            >
              No verifiable wallets came back for that email yet.
              This usually means one of two things:
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                <li>
                  No wallet uses that email -- check the spelling and
                  retry.
                </li>
                <li>
                  You've tried a few times in the last hour. The
                  recovery service throttles per email; wait a bit
                  and the next attempt should pick up your wallet.
                </li>
              </ul>
              <button
                type="button"
                className="btn btn-secondary btn-full"
                style={{ marginTop: 12 }}
                onClick={() => {
                  setOtp("");
                  setChallengeId(null);
                  setEmailMasked("");
                  void clearRecoverySession();
                  setStep("email");
                }}
              >
                Try a different email
              </button>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: 12, textAlign: "left", width: "100%" }}>
                <label className="input-label" htmlFor="recover-otp">One-time code</label>
                <input
                  id="recover-otp"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="123456"
                  maxLength={9}
                  style={{ width: "100%", boxSizing: "border-box" }}
                  autoComplete="one-time-code"
                />
              </div>
              <button
                className="btn btn-primary btn-full"
                onClick={verifyOtp}
                disabled={loading || !otp}
              >
                {loading ? "Verifying..." : "Verify"}
              </button>
              <button
                className="btn btn-link"
                type="button"
                onClick={resendOtp}
                disabled={loading || resending || resendCooldown > 0}
                style={{
                  marginTop: 8,
                  background: "none",
                  border: "none",
                  color: "var(--text-muted)",
                  cursor:
                    loading || resending || resendCooldown > 0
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
            </>
          )}
        </>
      )}

      {step === "pick" && (
        <>
          <p
            style={{
              fontSize: 12,
              color: "var(--text-secondary)",
              marginBottom: 8,
            }}
          >
            Multiple wallets are registered to this email. Pick the wallet
            first; we'll send a one-time code for only that wallet.
          </p>
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 8 }}>
            {candidates.map((c) => (
              <button
                key={c.candidateToken}
                type="button"
                disabled={loading}
                onClick={() => {
                  if (!challengeId) return;
                  void startOtpForCandidate(challengeId, c.candidateToken);
                }}
                style={{
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-primary)",
                  borderRadius: 8,
                  padding: "10px 12px",
                  textAlign: "left",
                  color: "var(--text-primary)",
                  cursor: loading ? "default" : "pointer",
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>{candidateAuthLabel(c)}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {candidateAddressLabel(c)}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {candidateCreatedLabel(c)}
                </div>
              </button>
            ))}
          </div>
        </>
      )}

      {step === "password" && keystoreMode === "unlocked" && (
        <>
          <p
            style={{
              fontSize: 12,
              color: "var(--text-secondary)",
              marginBottom: 12,
              lineHeight: 1.5,
            }}
          >
            Email verified. This wallet goes back into your wallet list;
            your other wallets, contacts and connected sites stay as they
            are.
            {verifyResult?.authMethod === "passkey"
              ? " You'll be asked to create a new passkey next."
              : ""}
          </p>
          <button
            className="btn btn-primary btn-full"
            onClick={completeRecovery}
            disabled={loading}
          >
            {loading ? statusMessage ?? "Finalizing..." : "Recover wallet"}
          </button>
        </>
      )}

      {step === "password" && keystoreMode !== "unlocked" && (
        <>
          <p
            style={{
              fontSize: 12,
              color: "var(--text-secondary)",
              marginBottom: 12,
              lineHeight: 1.5,
            }}
          >
            Email verified. Set a password to seal the wallet on this
            device{verifyResult?.authMethod === "passkey"
              ? "; you'll be asked to create a new passkey next"
              : ""}. This
            window stays open while you copy that password from another app.
          </p>
          <div style={{ marginBottom: 8, textAlign: "left", width: "100%" }}>
            <label className="input-label" htmlFor="recover-password">New password</label>
            <input
              id="recover-password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              style={{ width: "100%", boxSizing: "border-box" }}
              autoComplete="new-password"
            />
            {password && (
              <div
                style={{
                  marginTop: 4,
                  fontSize: 11,
                  color: "var(--text-muted)",
                }}
              >
                Strength: {scorePasswordStrength(password).label}
              </div>
            )}
          </div>
          <div style={{ marginBottom: 12, textAlign: "left", width: "100%" }}>
            <label className="input-label" htmlFor="recover-password-confirm">Confirm</label>
            <input
              id="recover-password-confirm"
              className="input"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Re-enter password"
              style={{ width: "100%", boxSizing: "border-box" }}
              autoComplete="new-password"
            />
          </div>
          <button
            className="btn btn-primary btn-full"
            onClick={completeRecovery}
            disabled={loading || unlocking || keystoreMode === null || !password || password !== confirm}
          >
            {loading
              ? statusMessage ?? "Finalizing..."
              : keystoreMode === "locked"
                ? "Replace and recover wallet"
                : "Recover wallet"}
          </button>
        </>
      )}
    </div>
  );
}
