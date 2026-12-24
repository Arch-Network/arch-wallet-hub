import { useState, useCallback, useEffect, useRef, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { encryptOtpCodeToBundle } from "@turnkey/crypto";
import { walletStore } from "../../state/wallet-store";
import { withTimeout } from "../../utils/timeout";
import { scorePasswordStrength } from "../../crypto/keystore-public";
import {
  createStandaloneHubClient,
  getExternalUserId,
  invalidateClientCache,
  deriveArchAccountAddress,
  isExistingHubUserWithoutSessionError,
  walletHubErrorStatus,
} from "../../utils/sdk";
import { emailWalletResourceId } from "../../utils/email-wallet";
import { writeHubToken } from "../../utils/hub-session-store";
import { generateRecoveryKeypair } from "../../crypto/turnkey-bundle";
import {
  isInSidePanel,
  isInStandalonePopupWindow,
  openWalletPopup,
} from "../../utils/runtime-context";
import {
  isLocalAccount,
  isWatchAccount,
  type AppState,
  type ExternalWalletProvider,
  type WalletAccount,
} from "../../state/types";
import { readHubToken } from "../../utils/hub-session-store";
import { mintHubSessionWithRecovery } from "../../session/hub-session-recovery";
import {
  EmailSessionNeededError,
  ensureSigningSessionForAccount,
} from "../../session/ensure-signing-session";
import { isSpentRecoveryChallenge } from "../../state/recovery-session";
import { createArchPasskey } from "../../session/passkey-hosted";
import { passkeyUserName } from "../../session/passkey-webauthn";
import RecoveryDisclosure from "../../components/RecoveryDisclosure";
import ConfirmRecoveryEmail from "../../components/ConfirmRecoveryEmail";
import RecoveryPhraseGrid from "../../components/RecoveryPhraseGrid";
import { keepWalletWindowOpen } from "../../utils/wallet-autoclose";
import ArchLogoAnimated from "../../components/ArchLogoAnimated";
import SignalFieldCanvas from "../../components/motion/SignalFieldCanvas";
import { usePointerGlow } from "../../components/motion/usePointerGlow";
import { externalWalletAdapters, getExternalWalletAdapter } from "../../wallets/external-wallets";
import { BridgeError } from "../../wallets/bridge/errors";
import { BRIDGE_TIMEOUT_MS } from "../../wallets/bridge/protocol";
import { connectionAddresses } from "../../wallets/relink";
import { CreateMethodStep, IntentStep } from "./IntentStep";
import ErrorBanner from "../../components/ErrorBanner";
import SegmentedControl from "../../components/SegmentedControl";
import {
  connectEthereumWallet,
  connectSolanaWallet,
  type WalletAuthChain,
  type WalletAuthConnection,
} from "../../wallets/wallet-auth";
import {
  generateMnemonic12,
  normalizeMnemonicPhrase,
  validateMnemonicPhrase,
} from "../../crypto/local-seed";
import { legacyLocalKeyFrom } from "../../state/local-account-keys";

interface OnboardingProps {
  onComplete: () => void;
  /** When true we skip the welcome screen and go straight to wallet-type choice (used by "Add Wallet" from Settings) */
  addMode?: boolean;
  /**
   * When true the user already has a wallet but it was stored
   * unencrypted (legacy plaintext blob); we ask them to set a password
   * and seal it. The Hub creation flow is skipped entirely.
   */
  secureLegacyState?: unknown;
}

type Step = "welcome" | "secure" | "creating" | "email-code" | "confirm-email";

/**
 * The welcome flow is split into a wizard. Each value here maps
 * to one screen the user sees on their way to creating a wallet.
 *
 *   0 -- "method" : pick passkey vs email auth (two big choice
 *                   cards, no inputs)
 *   1 -- "details": ask for wallet name + recovery email. Email
 *                   required iff the chosen method is "email"
 *   2 -- "password": choose an unlock password. Skipped entirely
 *                   in addMode (a wallet exists already, so the
 *                   keystore password is already set).
 *
 * Progressive disclosure keeps the popup feeling lightweight --
 * the user is never staring at more than two inputs at a time.
 */
type WizardStep = 0 | 1 | 2;
type WizardMethod = "passkey" | "email" | "wallet" | "seed" | "external" | null;

const SEED_MODE_OPTIONS: { id: "create" | "import"; label: string }[] = [
  { id: "create", label: "Create new phrase" },
  { id: "import", label: "Import existing" },
];
const MIN_PASSWORD_LENGTH = 8;
const EXISTING_HUB_USER_MESSAGE =
  "This device already has a wallet on the server. Recover it with your email to use it here.";
const ONBOARDING_HANDOFF_PREFIX = "arch_wallet_onboarding_handoff:";

/**
 * SECURITY: we deliberately do NOT carry the unlock password through
 * the side-panel -> popup handoff. `chrome.storage.session` is in
 * memory and not on disk, but is accessible to any execution context
 * within the extension origin (popup, sidepanel, service worker,
 * content scripts of extension pages) until the browser closes. A
 * future bug in an extension page (or a compromised dep that runs in
 * extension origin) would be able to read it.
 *
 * Instead, when the popup resumes onboarding, we reseat the wizard at
 * the password step (with the captured method/email/walletName) and
 * the user re-enters the password they chose moments ago. One extra
 * keystroke vs. a credential-leak class of bugs.
 */
interface OnboardingHandoff {
  method: "passkey" | "email" | "external" | "wallet";
  walletName: string;
  email: string;
  /**
   * For "external" handoffs we also remember which provider the user
   * picked in the originating context so the popup lands on the
   * password step directly instead of forcing them to re-pick.
   */
  externalProvider?: ExternalWalletProvider;
  /**
   * The wizard step the user was on. The popup jumps back to the
   * password step (so the user can re-supply it) unless we are in
   * addMode (no password needed).
   */
  wizardStep: WizardStep;
}

interface PasswordFieldsProps {
  password: string;
  confirm: string;
  onPassword: (v: string) => void;
  onConfirm: (v: string) => void;
}

function PasswordFields({ password, confirm, onPassword, onConfirm }: PasswordFieldsProps) {
  const strength = scorePasswordStrength(password);
  const mismatch = !!confirm && confirm !== password;
  return (
    <>
      <div className="onboarding-field">
        <label className="onboarding-field-label" htmlFor="onboarding-password">
          Password
        </label>
        <input
          id="onboarding-password"
          className="input"
          type="password"
          value={password}
          onChange={(e) => onPassword(e.target.value)}
          placeholder="At least 8 characters"
          autoComplete="new-password"
          aria-describedby={password ? "onboarding-password-strength" : undefined}
        />
        {password && (
          <p
            id="onboarding-password-strength"
            className="onboarding-field-status"
            data-tone={strength.score >= 3 ? "success" : "muted"}
          >
            Strength: {strength.label}
          </p>
        )}
      </div>
      <div className="onboarding-field">
        <label className="onboarding-field-label" htmlFor="onboarding-password-confirm">
          Confirm password
        </label>
        <input
          id="onboarding-password-confirm"
          className="input"
          type="password"
          value={confirm}
          onChange={(e) => onConfirm(e.target.value)}
          placeholder="Re-enter your password"
          autoComplete="new-password"
          aria-invalid={mismatch ? true : undefined}
          aria-describedby={mismatch ? "onboarding-password-mismatch" : undefined}
        />
        {mismatch && (
          <p
            id="onboarding-password-mismatch"
            className="onboarding-field-status"
            data-tone="danger"
            role="alert"
          >
            Passwords do not match
          </p>
        )}
      </div>
    </>
  );
}

/**
 * A Hub session token for this install's user, reusing a cached one or
 * minting one with the active wallet. Throws with the reason when no
 * token can be had, so a later 401 can say why.
 */
async function sessionTokenForExistingUser(state: AppState): Promise<string> {
  const externalUserId = await getExternalUserId();
  for (const account of state.accounts) {
    const token = await readHubToken(externalUserId, account.id);
    if (token) return token;
  }
  const active = state.accounts.find((a) => a.id === state.activeAccountId);
  // Seed wallets sign in as their own Hub user, not this install's.
  const canSignIn = (a: WalletAccount) => !isWatchAccount(a) && !isLocalAccount(a);
  const signer =
    (active && canSignIn(active) ? active : state.accounts.find(canSignIn)) ?? null;
  if (!signer) throw new Error("No signing wallet available to sign in to the server with.");
  try {
    await ensureSigningSessionForAccount(signer);
    await mintHubSessionWithRecovery(signer, state.network);
  } catch (e) {
    if (e instanceof EmailSessionNeededError) {
      throw new Error(
        `"${signer.label}" uses email sign-in. Sign in to it by email first (lock and unlock, or start a send), then add the new wallet.`,
      );
    }
    throw e;
  }
  const token = await readHubToken(externalUserId, signer.id);
  if (!token) {
    throw new Error(
      `Couldn't sign in to the server with "${signer.label}". Lock and unlock the wallet, then try again.`,
    );
  }
  return token;
}

export default function Onboarding({ onComplete, addMode, secureLegacyState }: OnboardingProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [step, setStep] = useState<Step>(secureLegacyState ? "secure" : "welcome");
  const [error, setError] = useState<string | null>(null);
  const [walletName, setWalletName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [statusMessage, setStatusMessage] = useState("Setting up your wallet...");
  const [emailCode, setEmailCode] = useState("");
  const [emailChallenge, setEmailChallenge] = useState<{
    challengeId: string;
    otpEncryptionTargetBundle: string;
    emailMasked: string;
  } | null>(null);
  const [confirmClient, setConfirmClient] = useState<Awaited<ReturnType<typeof createStandaloneHubClient>>["client"] | null>(null);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [changingConfirmEmail, setChangingConfirmEmail] = useState(false);

  // Wizard substate. `wizardStep` is the current screen index;
  // `wizardMethod` is the auth-method selected on step 0. Both
  // persist as the user moves back/forward so they don't have to
  // re-pick when correcting an earlier field.
  const [wizardStep, setWizardStep] = useState<WizardStep>(0);
  const [wizardMethod, setWizardMethod] = useState<WizardMethod>(null);
  const [externalProvider, setExternalProvider] = useState<ExternalWalletProvider | null>(null);
  const [walletAuthConnection, setWalletAuthConnection] = useState<WalletAuthConnection | null>(null);
  const [walletAuthConnecting, setWalletAuthConnecting] = useState<WalletAuthChain | null>(null);
  const [seedMode, setSeedMode] = useState<"create" | "import">("create");
  const [generatedMnemonic, setGeneratedMnemonic] = useState<string>(() => generateMnemonic12());
  const [seedBackedUpChecked, setSeedBackedUpChecked] = useState(false);
  const [importMnemonicInput, setImportMnemonicInput] = useState("");
  const [seedCopied, setSeedCopied] = useState(false);

  // The new phrase exists only on this screen until setup finishes, and
  // the user has to leave the window to write it down or fetch one.
  const onSeedPath = wizardMethod === "seed";
  useEffect(() => (onSeedPath ? keepWalletWindowOpen() : undefined), [onSeedPath]);
  // Step 0 asks intent first; "Create" then asks passkey vs email.
  const [createChoice, setCreateChoice] = useState(false);
  // Set when the chosen wallet isn't installed; rendered beside the error.
  const [installLink, setInstallLink] = useState<{ label: string; url: string } | null>(null);

  // Each create/verify/connect run gets an id. Cancel bumps it, and
  // every continuation checks its id is still current before touching
  // state or the keystore, so an abandoned run can't finish onboarding
  // or overwrite the screen later.
  const attemptRef = useRef(0);
  const beginAttempt = useCallback(() => ++attemptRef.current, []);
  const isCurrentAttempt = useCallback((id: number) => attemptRef.current === id, []);
  // False once the request that creates the wallet on the server has
  // been sent. Cancelling after that point would leave a server-side
  // wallet this device never stores.
  const [cancellable, setCancellable] = useState(true);

  // `lastWizardStep` collapses the password screen out of the
  // flow when we're adding a wallet to an already-unlocked
  // keystore. Doing this here (instead of skipping conditionally
  // inside goNext) keeps the progress dot count honest.
  const lastWizardStep: WizardStep = addMode ? 1 : 2;
  const totalWizardSteps = lastWizardStep + 1;

  useEffect(() => {
    invalidateClientCache();
  }, []);

  useEffect(() => {
    if (secureLegacyState) return;
    const handoffId = searchParams.get("resumeOnboarding");
    if (!handoffId) return;

    let cancelled = false;
    (async () => {
      const key = `${ONBOARDING_HANDOFF_PREFIX}${handoffId}`;
      const result = await chrome.storage.session.get(key);
      const payload = result[key] as OnboardingHandoff | undefined;
      await chrome.storage.session.remove(key);
      if (cancelled || !payload) return;

      setWizardMethod(payload.method);
      setWalletName(payload.walletName);
      setEmail(payload.email);
      if (payload.externalProvider) {
        setExternalProvider(payload.externalProvider);
      }
      // Password is intentionally NOT carried through the handoff.
      // Reseat at the password step so the user re-enters it; the
      // captured method/email/walletName mean they only need to type
      // the password.
      setPassword("");
      setConfirmPassword("");
      setWizardStep(Math.min(payload.wizardStep, lastWizardStep) as WizardStep);

      const next = new URLSearchParams(searchParams);
      next.delete("resumeOnboarding");
      setSearchParams(next, { replace: true });
    })().catch(() => {
      const next = new URLSearchParams(searchParams);
      next.delete("resumeOnboarding");
      setSearchParams(next, { replace: true });
    });

    return () => {
      cancelled = true;
    };
  }, [secureLegacyState, searchParams, setSearchParams, lastWizardStep]);

  const buildClient = useCallback(async () => {
    const { client, state } = await createStandaloneHubClient(
      "Missing Wallet Hub API key. Set WXT_HUB_API_KEY_DEV in apps/chrome-wallet/.env.local and rebuild, or add the key in Settings after onboarding.",
    );
    // The Hub refuses to attach a new wallet to a user that already owns
    // one unless the request carries that user's session. Not every user
    // needs one (watch-only wallets have no Hub credentials), so a failed
    // mint isn't fatal here; hubErrorMessage reports it if the Hub 401s.
    let sessionFailure: string | null = null;
    if (addMode && state) {
      try {
        client.setSessionToken(await sessionTokenForExistingUser(state));
      } catch (e: any) {
        sessionFailure = e?.message || "Couldn't sign in to the server.";
      }
    }
    return { client, sessionFailure };
  }, [addMode]);

  /** User-facing text for a failed create/link request. */
  const hubErrorMessage = useCallback(
    (e: any, fallback: string, sessionFailure: string | null): string => {
      if (isExistingHubUserWithoutSessionError(e)) {
        if (!addMode) return EXISTING_HUB_USER_MESSAGE;
        if (sessionFailure) return sessionFailure;
      }
      return fallback;
    },
    [addMode],
  );

  const finishOnboarding = useCallback(() => {
    onComplete();
    if (addMode) {
      navigate("/dashboard");
    }
  }, [onComplete, addMode, navigate]);

  const validatePassword = useCallback((): string | null => {
    if (!addMode) {
      if (password.length < MIN_PASSWORD_LENGTH)
        return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
      if (password !== confirmPassword) return "Passwords do not match";
    }
    return null;
  }, [password, confirmPassword, addMode]);

  // Phase 1.1 + 1.10: Seal a legacy plaintext state under a fresh password.
  const sealLegacyAndExit = useCallback(async () => {
    // Local and quick; there is nothing to cancel.
    beginAttempt();
    setCancellable(false);
    setStep("creating");
    setStatusMessage("Securing your wallet...");
    setError(null);
    try {
      const err = validatePassword();
      if (err) throw new Error(err);
      await walletStore.sealLegacyState(password, secureLegacyState);
      finishOnboarding();
    } catch (e: any) {
      setError(e?.message || "Failed to secure wallet");
      setStep("secure");
    }
  }, [password, secureLegacyState, validatePassword, finishOnboarding, beginAttempt]);

  const beginPasskeyEmailConfirm = useCallback(async () => {
    const err = validatePassword();
    if (err) {
      setError(err);
      return;
    }
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Recovery email is required for passkey wallets");
      return;
    }
    if (isInSidePanel()) {
      try {
        const handoffId =
          self.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await chrome.storage.session.set({
          [`${ONBOARDING_HANDOFF_PREFIX}${handoffId}`]: {
            method: "passkey",
            walletName,
            email: trimmedEmail,
            wizardStep: lastWizardStep,
          } satisfies OnboardingHandoff,
        });
        await openWalletPopup({
          path: addMode ? "/add-wallet" : "/",
          query: {
            resumeOnboarding: handoffId,
          },
        });
        setError(
          "Continue in the popup window to create a passkey. The side panel can't show passkey prompts.",
        );
      } catch (e: any) {
        setError(e?.message || "Could not open the wallet popup");
      }
      return;
    }
    try {
      const built = await buildClient();
      setConfirmClient(built.client);
      setConfirmEmail(trimmedEmail);
      setChangingConfirmEmail(false);
      setStep("confirm-email");
    } catch (e: any) {
      setError(e?.message || "Could not start email confirmation");
    }
  }, [validatePassword, email, walletName, lastWizardStep, addMode, buildClient]);

  const createNonCustodialWallet = useCallback(async (confirmationId?: string) => {
    const err = validatePassword();
    if (err) {
      setError(err);
      return;
    }
    const trimmedEmail = (confirmEmail || email).trim();
    if (!trimmedEmail) {
      setError("Recovery email is required for passkey wallets");
      return;
    }
    if (isInSidePanel()) {
      try {
        const handoffId =
          self.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await chrome.storage.session.set({
          [`${ONBOARDING_HANDOFF_PREFIX}${handoffId}`]: {
            method: "passkey",
            walletName,
            email: trimmedEmail,
            // password is intentionally omitted from the handoff;
            // the popup re-prompts. See OnboardingHandoff comment.
            wizardStep: lastWizardStep,
          } satisfies OnboardingHandoff,
        });
        await openWalletPopup({
          path: addMode ? "/add-wallet" : "/",
          query: {
            resumeOnboarding: handoffId,
          },
        });
        setError(
          "Continue in the popup window to create a passkey. The side panel can't show passkey prompts.",
        );
      } catch (e: any) {
        setError(e?.message || "Could not open the wallet popup");
      }
      return;
    }
    const attempt = beginAttempt();
    setCancellable(true);
    setStep("creating");
    setError(null);
    setStatusMessage("Fetching server configuration...");
    let sessionFailure: string | null = null;
    try {
      const built = await buildClient();
      if (!isCurrentAttempt(attempt)) return;
      const client = built.client;
      sessionFailure = built.sessionFailure;
      const externalUserId = await getExternalUserId();

      const config = await withTimeout(
        client.getTurnkeyConfig(),
        15_000,
        "Fetching server configuration timed out",
      );
      if (!isCurrentAttempt(attempt)) return;

      const displayName = walletName.trim() || "Arch Wallet";
      const walletLabel = walletName.trim() || "Passkey Wallet";
      setStatusMessage("Follow the passkey prompt.");

      const passkey = await withTimeout(
        createArchPasskey({
          apiBaseUrl: config.apiBaseUrl,
          organizationId: config.organizationId,
          userName: passkeyUserName(walletLabel),
          displayName,
        }),
        180_000,
        "Creating passkey timed out",
      );
      if (!isCurrentAttempt(attempt)) return;

      setStatusMessage("Creating your wallet on the server...");
      setCancellable(false);

      const idempotencyKey =
        self.crypto?.randomUUID?.() ??
        `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const result = await withTimeout(
        client.createTurnkeyPasskeyWallet({
          idempotencyKey,
          body: {
            externalUserId,
            userEmail: trimmedEmail,
            ...(confirmationId ? { confirmationId } : {}),
            passkey: {
              challenge: passkey.encodedChallenge,
              attestation: passkey.attestation,
            },
          },
        }),
        45_000,
        "Creating wallet on the server timed out",
      );
      if (!isCurrentAttempt(attempt)) return;

      const account: WalletAccount = {
        id: result.resourceId,
        label: walletLabel,
        btcAddress: result.defaultAddress ?? "",
        publicKeyHex: result.defaultPublicKeyHex ?? "",
        archAddress: result.defaultPublicKeyHex
          ? deriveArchAccountAddress(result.defaultPublicKeyHex)
          : undefined,
        kind: "turnkey",
        turnkeyResourceId: result.resourceId,
        organizationId: result.organizationId,
        authMethod: "passkey",
        passkeyCredentialId: passkey.attestation.credentialId,
        recoveryEmail: trimmedEmail,
        // Passkey wallets recover by re-attaching a new passkey via
        // the email recovery flow.
        createdAt: Date.now(),
      };

      if (addMode) {
        // Adding to an unlocked wallet -- no need to seal a new keystore.
        await walletStore.addAccount(account);
      } else {
        await walletStore.completeOnboarding(password, account);
      }
      finishOnboarding();
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      setError(hubErrorMessage(e, e?.message || "Failed to create passkey wallet", sessionFailure));
      setStep("welcome");
    }
  }, [finishOnboarding, buildClient, addMode, walletName, email, confirmEmail, password, validatePassword, beginAttempt, isCurrentAttempt, hubErrorMessage]);

  /**
   * Email wallets are created by proving the inbox. `POST /turnkey/email-wallets`
   * is closed; the Hub creates the wallet inside `POST /recovery/email/signin/verify`
   * after the code checks out. Signing still opens later through the
   * recovery OTP, which finds this wallet by the recovery email verify stored.
   */
  const sendEmailCode = useCallback(async (notice?: string) => {
    const err = validatePassword();
    if (err) {
      setError(err);
      return;
    }
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Email is required to create an email wallet");
      return;
    }
    const attempt = beginAttempt();
    setCancellable(true);
    setStep("creating");
    setError(null);
    setStatusMessage("Sending a code to your email...");
    try {
      const { client } = await buildClient();
      if (!isCurrentAttempt(attempt)) return;
      const started = await withTimeout(
        client.startEmailSignIn({ email: trimmedEmail }),
        45_000,
        "Sending a code to your email timed out",
      );
      if (!isCurrentAttempt(attempt)) return;
      if (notice) setError(notice);
      setEmailChallenge({
        challengeId: started.challengeId,
        otpEncryptionTargetBundle: started.otpEncryptionTargetBundle,
        emailMasked: started.emailMasked,
      });
      setEmailCode("");
      setStep("email-code");
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      setError(e?.message || "Failed to send a code");
      setStep("welcome");
    }
  }, [buildClient, email, validatePassword, beginAttempt, isCurrentAttempt]);

  const verifyEmailCode = useCallback(async () => {
    if (!emailChallenge) return;
    const code = emailCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code from the email");
      return;
    }
    const trimmedEmail = email.trim();
    const attempt = beginAttempt();
    setCancellable(true);
    setStep("creating");
    setError(null);
    setStatusMessage("Checking the code...");
    // Once verify has been sent the Hub may have spent the code and
    // created the wallet, so a failure starts a new sign-in instead of
    // asking for this code again (it would 410). The exception is the
    // Hub answering verify itself with 401: a wrong code, still usable.
    let verifySent = false;
    let verifyAnswered = false;
    try {
      const { client } = await buildClient();
      if (!isCurrentAttempt(attempt)) return;
      const keypair = await generateRecoveryKeypair();
      const encryptedOtpBundle = await encryptOtpCodeToBundle(
        code,
        emailChallenge.otpEncryptionTargetBundle,
        keypair.publicKeyHex,
      );
      if (!isCurrentAttempt(attempt)) return;
      setCancellable(false);
      verifySent = true;
      const verified = await withTimeout(
        client.verifyEmailSignIn({
          challengeId: emailChallenge.challengeId,
          encryptedOtpBundle,
        }),
        45_000,
        "Checking the code timed out",
      );
      verifyAnswered = true;
      if (!isCurrentAttempt(attempt)) return;
      if (!verified.externalUserId) {
        throw new Error("The code was accepted, but no account came back");
      }
      const installId = await getExternalUserId();
      if (addMode && verified.externalUserId !== installId) {
        setEmailChallenge(null);
        setError(
          "That email belongs to a different Arch account. Recover it from a browser that doesn't already have a wallet.",
        );
        setStep("welcome");
        return;
      }
      client.setSessionToken(verified.sessionToken);
      const listed = verified.resourceId
        ? []
        : (await client.listTurnkeyWallets(verified.externalUserId)).wallets;
      const resourceId = emailWalletResourceId(verified, listed);
      if (!resourceId) {
        throw new Error("The code was accepted, but the wallet record did not come back. Request a new code.");
      }
      if (!addMode) await walletStore.setInstallId(verified.externalUserId);
      const expiresAtMs = Date.parse(verified.sessionExpiresAt);
      await writeHubToken(
        verified.externalUserId,
        resourceId,
        verified.sessionToken,
        Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 23 * 60 * 60 * 1000,
      );

      const account: WalletAccount = {
        id: resourceId,
        label: walletName.trim() || "Email Wallet",
        btcAddress: verified.defaultAddress ?? "",
        publicKeyHex: verified.defaultPublicKeyHex ?? "",
        archAddress: verified.defaultPublicKeyHex
          ? deriveArchAccountAddress(verified.defaultPublicKeyHex)
          : undefined,
        kind: "turnkey",
        turnkeyResourceId: resourceId,
        organizationId: verified.organizationId,
        authMethod: "email",
        recoveryEmail: trimmedEmail,
        // The first signature still opens an IndexedDB session through
        // the recovery OTP. This code only proved the inbox and created
        // the wallet.
        createdAt: Date.now(),
      };

      if (!isCurrentAttempt(attempt)) return;
      if (addMode) {
        await walletStore.addAccount(account);
      } else {
        await walletStore.completeOnboarding(password, account);
      }
      finishOnboarding();
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      // Signing in again finds the wallet if the Hub already created it.
      const wrongCode = !verifyAnswered && walletHubErrorStatus(e) === 401;
      if (isSpentRecoveryChallenge(e) || (verifySent && !wrongCode)) {
        setEmailChallenge(null);
        void sendEmailCode(
          isSpentRecoveryChallenge(e)
            ? "That code was already used. We sent a new one."
            : `${e?.message || "Something went wrong after the code was checked"}. We sent a new code; enter that one to finish.`,
        );
        return;
      }
      setError(e?.message || "Failed to create email wallet");
      setStep(emailChallenge ? "email-code" : "welcome");
    }
  }, [
    addMode,
    buildClient,
    email,
    emailChallenge,
    emailCode,
    finishOnboarding,
    password,
    walletName,
    beginAttempt,
    isCurrentAttempt,
    sendEmailCode,
  ]);

  const connectExternalWallet = useCallback(async () => {
    const err = validatePassword();
    if (err) {
      setError(err);
      return;
    }
    if (!externalProvider) {
      setError("Choose a wallet to connect");
      return;
    }

    // Toolbar-popup hosts (the small panel Chrome attaches to the
    // browser-action icon) are auto-dismissed by Chrome the moment any
    // other window steals focus. The external-wallet connector is
    // opened with `focused: true`, so kicking the flow off from the
    // toolbar popup kills the popup's JS context mid-stream and
    // strands the user with no UI to land on after the wallet hub
    // verifies. Rehost into a standalone Chrome popup window (same
    // pattern createNonCustodialWallet uses to escape the side panel
    // for passkey ceremonies) so the flow survives focus loss and
    // lands on /dashboard when it completes.
    if (!isInSidePanel() && !(await isInStandalonePopupWindow())) {
      try {
        const handoffId =
          self.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await chrome.storage.session.set({
          [`${ONBOARDING_HANDOFF_PREFIX}${handoffId}`]: {
            method: "external",
            walletName,
            email: "",
            externalProvider,
            // password is intentionally omitted (see OnboardingHandoff
            // comment); user re-types it in the popup window.
            wizardStep: lastWizardStep,
          } satisfies OnboardingHandoff,
        });
        await openWalletPopup({
          path: addMode ? "/add-wallet" : "/",
          query: { resumeOnboarding: handoffId },
        });
        setError(
          "Continue in the popup window to finish connecting your wallet.",
        );
      } catch (e: any) {
        setError(e?.message || "Could not open the wallet popup");
      }
      return;
    }

    const attempt = beginAttempt();
    setCancellable(true);
    setStep("creating");
    setError(null);
    setInstallLink(null);
    setStatusMessage("Connecting to your wallet...");
    let phase: string = "init";
    let sessionFailure: string | null = null;
    try {
      phase = "buildClient";
      console.log("[ArchWallet] external onboarding:", phase);
      const built = await buildClient();
      if (!isCurrentAttempt(attempt)) return;
      const client = built.client;
      sessionFailure = built.sessionFailure;
      const state = await walletStore.getState().catch(() => null);
      const externalUserId = await getExternalUserId();
      const adapter = getExternalWalletAdapter(externalProvider);

      phase = "adapter.connect";
      console.log("[ArchWallet] external onboarding:", phase);
      // The bridge reports its own typed timeout first; this only catches a dead background.
      // A first setup has no chosen network yet, so it takes the wallet's.
      const connected = await withTimeout(
        adapter.connect(state?.network ?? "testnet4", !addMode),
        BRIDGE_TIMEOUT_MS.connect + 15_000,
        `Connecting ${adapter.label} timed out`,
      );
      if (!isCurrentAttempt(attempt)) return;
      const network = connected.network;
      const hubNetwork = network === "mainnet" ? "mainnet" : "testnet";

      setStatusMessage("Preparing ownership challenge...");
      phase = "createWalletLinkChallenge";
      console.log("[ArchWallet] external onboarding:", phase, {
        externalUserId,
        walletProvider: connected.provider,
        address: connected.address,
        network: hubNetwork,
      });
      const challenge = await withTimeout(
        client.createWalletLinkChallenge({
          externalUserId,
          walletProvider: connected.provider,
          address: connected.address,
          network: hubNetwork,
          // Canonical Arch identity is the UNTWEAKED internal pubkey; the Hub
          // can only derive it when we pass the wallet's public key (the
          // taproot address alone yields the tweaked output key).
          publicKeyHex: connected.publicKeyHex || undefined,
        }),
        15_000,
        "Creating wallet-link challenge timed out",
      );
      if (!isCurrentAttempt(attempt)) return;

      setStatusMessage(`Confirm ownership in ${adapter.label}...`);
      phase = "adapter.signMessage";
      console.log("[ArchWallet] external onboarding:", phase);
      const signed = await withTimeout(
        adapter.signMessage({
          address: connected.address,
          message: challenge.message,
          network,
        }),
        BRIDGE_TIMEOUT_MS.signMessage + 15_000,
        `Signing with ${adapter.label} timed out`,
      );
      if (!isCurrentAttempt(attempt)) return;

      setStatusMessage("Verifying linked wallet...");
      setCancellable(false);
      phase = "verifyWalletLinkChallenge";
      console.log("[ArchWallet] external onboarding:", phase, {
        challengeId: challenge.challengeId,
        schemeHint: signed.schemeHint,
      });
      const verified = await withTimeout(
        client.verifyWalletLinkChallenge({
          externalUserId,
          challengeId: challenge.challengeId,
          signature: signed.signature,
          schemeHint: signed.schemeHint,
        }),
        15_000,
        "Verifying wallet link timed out",
      );
      if (!isCurrentAttempt(attempt)) return;

      const account: WalletAccount = {
        id: verified.linkedWalletId,
        label: walletName.trim() || `${adapter.label} Wallet`,
        btcAddress: verified.address,
        publicKeyHex: connected.publicKeyHex,
        // Prefer the locally derived CANONICAL identity (untweaked internal
        // key). Older Hubs echo the address-decoded (tweaked) key here, which
        // points at the wrong Arch account.
        archAddress:
          (connected.publicKeyHex ? deriveArchAccountAddress(connected.publicKeyHex) : undefined) ||
          verified.archAccountAddress,
        kind: "external",
        turnkeyResourceId: "",
        organizationId: "",
        authMethod: "external",
        externalProvider: connected.provider,
        linkedWalletId: verified.linkedWalletId,
        verificationScheme: verified.verificationScheme,
        addresses: connectionAddresses(connected, network),
        createdAt: Date.now(),
      };

      phase = addMode ? "walletStore.addAccount" : "walletStore.completeOnboarding";
      console.log("[ArchWallet] external onboarding:", phase);
      if (addMode) {
        await walletStore.addAccount(account);
      } else {
        await walletStore.completeOnboarding(password, account, network);
      }
      finishOnboarding();
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      console.error("[ArchWallet] external onboarding failed at phase:", phase, e);
      if (e instanceof BridgeError && e.code === "PROVIDER_MISSING") {
        const missing = getExternalWalletAdapter(externalProvider);
        setInstallLink({ label: missing.label, url: missing.installUrl });
      }
      setError(
        e instanceof BridgeError
          ? e.message
          : hubErrorMessage(
              e,
              `[${phase}] ${e?.message || "Failed to connect external wallet"}`,
              sessionFailure,
            ),
      );
      setStep("welcome");
    } finally {
      // Tear down the background-managed connector popup only if this
      // attempt is still current; Cancel already closed it and a newer
      // attempt may have opened a fresh one.
      if (isCurrentAttempt(attempt)) {
        try {
          await chrome.runtime.sendMessage({ type: "CLOSE_EXTERNAL_CONNECTOR" });
        } catch {
          /* SW gone / no connector ever opened */
        }
      }
    }
  }, [
    addMode,
    buildClient,
    externalProvider,
    finishOnboarding,
    lastWizardStep,
    password,
    validatePassword,
    walletName,
    beginAttempt,
    isCurrentAttempt,
    hubErrorMessage,
  ]);

  // ── Wizard navigation ──────────────────────────────────────
  //
  // The wizard is deliberately simple: a single linear flow with
  // back + next. Validation locks Next per-step; clicking the
  // final Next ("Create wallet") dispatches to the appropriate
  // creator based on `wizardMethod`.
  //
  // We *don't* surface a "skip recovery email" confirmation modal
  // anymore -- the email step's own hint text is honest about the
  // trade-off, and the wizard's progressive disclosure already
  // gives users time to consider. Adding a modal on top would
  // double-prompt for the same decision.

  const chooseMethod = useCallback((method: "passkey" | "email" | "external" | "wallet" | "seed") => {
    setWizardMethod(method);
    setError(null);
    setWizardStep(1);
  }, []);

  const goNext = useCallback(() => {
    setError(null);
    setWizardStep((s) => Math.min(s + 1, lastWizardStep) as WizardStep);
  }, [lastWizardStep]);

  const goBack = useCallback(() => {
    setError(null);
    setWizardStep((s) => Math.max(s - 1, 0) as WizardStep);
  }, []);

  const handleConnectAuthWallet = useCallback(async (chain: WalletAuthChain) => {
    setError(null);
    // Same standalone-window handoff as connectExternalWallet: opening the
    // focused connector window kills an anchored toolbar popup mid-flow.
    if (!isInSidePanel() && !(await isInStandalonePopupWindow())) {
      try {
        const handoffId =
          self.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await chrome.storage.session.set({
          [`${ONBOARDING_HANDOFF_PREFIX}${handoffId}`]: {
            method: "wallet",
            walletName,
            email: "",
            wizardStep: 1,
          } satisfies OnboardingHandoff,
        });
        await openWalletPopup({
          path: addMode ? "/add-wallet" : "/",
          query: { resumeOnboarding: handoffId },
        });
        setError(
          "Continue in the popup window to finish connecting your wallet.",
        );
      } catch (e: any) {
        setError(e?.message || "Could not open the wallet popup");
      }
      return;
    }

    setWalletAuthConnecting(chain);
    try {
      const conn =
        chain === "ethereum"
          ? await connectEthereumWallet()
          : await connectSolanaWallet();
      setWalletAuthConnection(conn);
      if (!walletName.trim()) {
        setWalletName(`${conn.providerName} Auth Wallet`);
      }
    } catch (e: any) {
      setError(e?.message || `Failed to connect ${chain} wallet`);
    } finally {
      setWalletAuthConnecting(null);
    }
  }, [addMode, walletName]);

  const createWalletAuthWallet = useCallback(async () => {
    setError(null);
    if (!walletAuthConnection) {
      setError("Connect an Ethereum or Solana wallet first.");
      return;
    }
    if (!addMode) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match");
        return;
      }
    }

    const attempt = beginAttempt();
    setCancellable(true);
    setStep("creating");
    setStatusMessage("Creating wallet...");

    let sessionFailure: string | null = null;
    try {
      const built = await buildClient();
      if (!isCurrentAttempt(attempt)) return;
      const client = built.client;
      sessionFailure = built.sessionFailure;
      const externalUserId = await getExternalUserId();
      const state = await walletStore.getState();
      const network = state?.network ?? "testnet4";

      const label = walletName.trim() || `${walletAuthConnection.providerName} Wallet`;
      const isMainnet = network === "mainnet";
      const addressFormat = isMainnet
        ? "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR"
        : "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR";
      const derivationPath = isMainnet ? "m/86'/0'/0'/0/0" : "m/86'/1'/0'/0/0";

      setCancellable(false);
      const created = await client.createTurnkeyWalletAuthWallet({
        idempotencyKey: crypto.randomUUID(),
        body: {
          externalUserId,
          label,
          walletName: label,
          addressFormat,
          derivationPath,
          publicKey: walletAuthConnection.publicKeyHex,
          curveType: walletAuthConnection.curveType,
          walletChain: walletAuthConnection.chain,
          walletAddress: walletAuthConnection.address,
          connectMessage: walletAuthConnection.connectMessage,
          signature: walletAuthConnection.signatureHex,
        },
      });
      if (!isCurrentAttempt(attempt)) return;

      const btcAddress = created.defaultAddress || created.addresses[0] || "";
      const publicKeyHex = created.defaultPublicKeyHex || "";
      const account: WalletAccount = {
        id: created.resourceId,
        label,
        btcAddress,
        publicKeyHex,
        archAddress: publicKeyHex ? deriveArchAccountAddress(publicKeyHex) : undefined,
        kind: "turnkey",
        turnkeyResourceId: created.resourceId,
        organizationId: created.organizationId,
        authMethod: "wallet",
        authWalletChain: walletAuthConnection.chain,
        authWalletAddress: walletAuthConnection.address,
        authWalletPublicKey: walletAuthConnection.publicKeyHex,
        createdAt: Date.now(),
      };

      if (addMode) {
        await walletStore.addAccount(account);
      } else {
        await walletStore.completeOnboarding(password, account, network);
      }
      onComplete();
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      setError(hubErrorMessage(e, e?.message || "Failed to create wallet", sessionFailure));
      setStep("welcome");
    }
  }, [
    walletAuthConnection,
    addMode,
    password,
    confirmPassword,
    beginAttempt,
    isCurrentAttempt,
    buildClient,
    walletName,
    onComplete,
    hubErrorMessage,
  ]);

  const createLocalSeedWallet = useCallback(async () => {
    const mnemonic =
      seedMode === "create"
        ? generatedMnemonic
        : normalizeMnemonicPhrase(importMnemonicInput);
    if (!validateMnemonicPhrase(mnemonic)) {
      setError("Please enter a valid 12 or 24-word BIP-39 recovery phrase.");
      return;
    }
    if (!addMode) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match");
        return;
      }
    }
    const attempt = beginAttempt();
    setError(null);
    setCancellable(false);
    setStatusMessage(
      seedMode === "create"
        ? "Creating your local wallet..."
        : "Importing your recovery phrase...",
    );
    setStep("creating");
    try {
      const existingState = await walletStore.getState().catch(() => null);
      const network = existingState?.network ?? "testnet4";
      const localKeys = await walletStore.deriveLocalKeys(mnemonic);
      if (!isCurrentAttempt(attempt)) return;

      const id = `local-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
      const account: WalletAccount = {
        id,
        label: walletName.trim() || "Seed Wallet",
        ...localKeys[network],
        localKeys,
        // An imported phrase may have been used with a build up to 0.10.3,
        // which created wallets on testnet4 and showed that key on mainnet.
        ...(seedMode === "import"
          ? { legacyLocalKey: legacyLocalKeyFrom(localKeys, "testnet4") }
          : {}),
        kind: "local",
        turnkeyResourceId: "",
        organizationId: "",
        authMethod: "seed",
        createdAt: Date.now(),
      };
      if (addMode) {
        await walletStore.addAccount(account, { localMnemonic: mnemonic });
      } else {
        await walletStore.completeOnboarding(password, account, network, {
          localMnemonic: mnemonic,
        });
      }
      finishOnboarding();
    } catch (e: any) {
      if (!isCurrentAttempt(attempt)) return;
      setError(e?.message || "Failed to set up local wallet");
      setStep("welcome");
    }
  }, [
    seedMode,
    generatedMnemonic,
    importMnemonicInput,
    addMode,
    password,
    confirmPassword,
    beginAttempt,
    isCurrentAttempt,
    walletName,
    finishOnboarding,
  ]);

  const submitWizard = useCallback(() => {
    if (wizardMethod === "passkey") void beginPasskeyEmailConfirm();
    else if (wizardMethod === "email") void sendEmailCode();
    else if (wizardMethod === "wallet") void createWalletAuthWallet();
    else if (wizardMethod === "seed") void createLocalSeedWallet();
    else if (wizardMethod === "external") void connectExternalWallet();
  }, [
    wizardMethod,
    beginPasskeyEmailConfirm,
    sendEmailCode,
    createWalletAuthWallet,
    createLocalSeedWallet,
    connectExternalWallet,
  ]);

  // Per-step validity drives the Next button's disabled state.
  const detailsValid =
    wizardMethod === "external"
      ? Boolean(externalProvider)
      : wizardMethod === "wallet"
        ? Boolean(walletAuthConnection)
        : wizardMethod === "seed"
          ? seedMode === "create"
            ? seedBackedUpChecked
            : validateMnemonicPhrase(importMnemonicInput)
          : email.trim().length > 0;
  const passwordValid =
    addMode ||
    (password.length >= MIN_PASSWORD_LENGTH && password === confirmPassword);
  const onLastStep = wizardStep === lastWizardStep;

  const nextDisabled =
    (wizardStep === 1 && !detailsValid) ||
    (wizardStep === 2 && !passwordValid);

  const handlePrimary = useCallback(() => {
    if (onLastStep) submitWizard();
    else goNext();
  }, [onLastStep, submitWizard, goNext]);

  // Used by the <form> wrappers below so pressing Enter inside any
  // input on steps 1/2 triggers the same Continue/Create action as
  // the primary button. We re-check `nextDisabled` here because the
  // submit button's `disabled` attribute alone won't stop an implicit
  // form submission when validation flips between renders.
  const handleWizardSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (nextDisabled) return;
      handlePrimary();
    },
    [nextDisabled, handlePrimary],
  );

  if (step === "confirm-email" && confirmClient) {
    return (
      <div className="onboarding">
        <SignalFieldCanvas />
        <div className="onboarding-logo">
          <ArchLogoAnimated />
        </div>
        {changingConfirmEmail ? (
          <form
            className="onboarding-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirmEmail.trim()) return;
              setChangingConfirmEmail(false);
            }}
          >
            <h1 className="onboarding-title">Use a different email</h1>
            <p className="onboarding-sub">Enter the address that should receive recovery codes.</p>
            <input
              className="input"
              type="email"
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              autoComplete="email"
            />
            <button className="btn btn-primary btn-full" type="submit" disabled={!confirmEmail.trim()}>
              Continue
            </button>
          </form>
        ) : (
          <ConfirmRecoveryEmail
            key={confirmEmail}
            client={confirmClient}
            email={confirmEmail.trim()}
            forCreate
            allowLater
            onConfirmed={(result) => {
              void createNonCustodialWallet(result.proofId);
            }}
            onLater={() => {
              void createNonCustodialWallet();
            }}
            onChangeEmail={() => setChangingConfirmEmail(true)}
          />
        )}
      </div>
    );
  }

  if (step === "email-code") {
    return (
      <div className="onboarding">
        <SignalFieldCanvas />
        <div className="onboarding-logo">
          <ArchLogoAnimated />
        </div>
        <h1 className="onboarding-title">Check your email</h1>
        <p className="onboarding-sub">
          {emailChallenge?.emailMasked
            ? `Enter the 6-digit code sent to ${emailChallenge.emailMasked}.`
            : "Enter the 6-digit code from the email."}{" "}
          This creates the wallet. You'll get another code the first time you sign.
        </p>
        {error && <ErrorBanner message={error} />}
        <form
          className="onboarding-form"
          onSubmit={(e) => {
            e.preventDefault();
            void verifyEmailCode();
          }}
          noValidate
        >
          <div className="onboarding-card">
            <div className="onboarding-field">
              <label className="onboarding-field-label" htmlFor="onboarding-email-code">
                Code
              </label>
              <input
                id="onboarding-email-code"
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={emailCode}
                onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="123456"
                autoFocus
              />
            </div>
          </div>
          <div className="onboarding-actions">
            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={emailCode.length !== 6}
            >
              Create wallet
            </button>
            <button
              type="button"
              className="btn btn-link"
              onClick={() => void sendEmailCode()}
            >
              Resend code
            </button>
            <button
              type="button"
              className="btn btn-link"
              onClick={() => {
                setError(null);
                setStep("welcome");
              }}
            >
              Back
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (step === "creating") {
    return (
      <div className="onboarding">
        <div className="spinner" style={{ width: 40, height: 40, borderWidth: 3 }} />
        <p style={{ color: "var(--text-secondary)" }}>{statusMessage}</p>
        {!cancellable && (
          <p style={{ color: "var(--text-muted)", fontSize: 12, margin: 0 }}>
            The server is finishing your wallet. This can't be cancelled now.
          </p>
        )}
        {cancellable && (
          <button
            type="button"
            className="btn btn-link"
            onClick={() => {
              // Abandon the run: its continuations see a stale id and stop.
              beginAttempt();
              if (wizardMethod === "external") {
                void chrome.runtime
                  .sendMessage({ type: "CLOSE_EXTERNAL_CONNECTOR" })
                  .catch(() => {});
              }
              setError("Wallet creation was cancelled. You can try again.");
              setStep("welcome");
            }}
            style={{
              marginTop: 12,
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
            }}
          >
            Cancel and go back
          </button>
        )}
      </div>
    );
  }

  if (step === "secure") {
    const secureDisabled = !password || password !== confirmPassword;
    return (
      <div className="onboarding">
        <SignalFieldCanvas />
        <div className="onboarding-logo">
          <ArchLogoAnimated />
        </div>
        <h1 className="onboarding-title">Secure your wallet</h1>
        <p className="onboarding-sub">
          Set a password to encrypt your existing wallet on this device.
          You'll need it every time you unlock.
        </p>

        {error && <ErrorBanner message={error} />}

        <form
          className="onboarding-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (secureDisabled) return;
            void sealLegacyAndExit();
          }}
          noValidate
        >
          <div className="onboarding-card">
            <PasswordFields
              password={password}
              confirm={confirmPassword}
              onPassword={setPassword}
              onConfirm={setConfirmPassword}
            />
          </div>

          <div className="onboarding-actions">
            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={secureDisabled}
            >
              Encrypt &amp; Continue
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ── Wizard render ──────────────────────────────────────────
  //
  // Headers vary by step so the user always knows what one
  // decision is being asked of them right now.
  const stepHeading = (() => {
    if (wizardStep === 0) {
      if (createChoice) return "Create a wallet";
      return addMode ? "Add a wallet" : "Welcome to Arch Wallet";
    }
    if (wizardStep === 1) return "Wallet details";
    return "Set an unlock password";
  })();

  const stepSubhead = (() => {
    if (wizardStep === 0) {
      if (createChoice) return "Choose how you'll approve transactions from this wallet.";
      return addMode
        ? "Create a new wallet or connect one you already use."
        : "Use Arch with the Bitcoin wallet you already trust, or create a new one.";
    }
    if (wizardStep === 1) {
      if (wizardMethod === "external") return "Pick the wallet you already use.";
      if (wizardMethod === "wallet") return "Connect an Ethereum or Solana wallet to approve transactions.";
      if (wizardMethod === "seed") return "Create a new 12-word recovery phrase or import an existing one.";
      return wizardMethod === "email"
        ? "We'll email codes here to approve signing and to recover this wallet."
        : "Give the wallet a name and recovery email.";
    }
    return "This unlocks Arch Wallet on this device. Transactions still need your approval.";
  })();

  const onSeedStep = wizardStep > 0 && wizardMethod === "seed";

  return (
    <div className="onboarding">
      {!onSeedStep && <SignalFieldCanvas />}
      <div className="onboarding-logo">
        <ArchLogoAnimated />
      </div>

      <div className="onboarding-progress" aria-hidden="true">
        {Array.from({ length: totalWizardSteps }).map((_, i) => (
          <span
            key={i}
            className="onboarding-progress-dot"
            data-active={i === wizardStep ? "true" : "false"}
            data-done={i < wizardStep ? "true" : "false"}
          />
        ))}
      </div>

      <h1 className="onboarding-title">{stepHeading}</h1>
      <p className="onboarding-sub">{stepSubhead}</p>

      {error && <ErrorBanner message={error} />}
      {error && installLink && (
        <a className="link-btn onboarding-install-link" href={installLink.url} target="_blank" rel="noreferrer">
          Install {installLink.label}
        </a>
      )}
      {error === EXISTING_HUB_USER_MESSAGE && (
        <button
          type="button"
          className="btn btn-secondary btn-full"
          onClick={() => navigate("/recover")}
        >
          Recover with email
        </button>
      )}

      {wizardStep === 0 && !createChoice && (
        <IntentStep
          onCreate={() => {
            setError(null);
            setCreateChoice(true);
          }}
          onConnect={() => chooseMethod("external")}
          onRestore={() => navigate("/recover")}
        />
      )}
      {wizardStep === 0 && createChoice && (
        <CreateMethodStep onPick={chooseMethod} onBack={() => setCreateChoice(false)} />
      )}

      {/* Steps 1 and 2 wrap their inputs + nav in a <form> so the
          browser's implicit "submit on Enter" behavior fires the
          primary action (Continue / Create wallet). The submit
          handler re-validates because the button's `disabled`
          attribute alone doesn't reliably block implicit submit
          across all browsers. */}
      {wizardStep > 0 && (
        <form className="onboarding-form" onSubmit={handleWizardSubmit} noValidate>
          {wizardStep === 1 && (
            wizardMethod === "external" ? (
              <ExternalProviderStep
                selected={externalProvider}
                walletName={walletName}
                onWalletName={setWalletName}
                onSelect={setExternalProvider}
              />
            ) : wizardMethod === "wallet" ? (
              <div className="onboarding-card">
                <div className="onboarding-field">
                  <label className="onboarding-field-label" htmlFor="onboarding-wallet-auth-name">
                    Wallet name
                  </label>
                  <input
                    id="onboarding-wallet-auth-name"
                    type="text"
                    className="input"
                    placeholder="My Wallet"
                    value={walletName}
                    onChange={(e) => setWalletName(e.target.value)}
                  />
                </div>
                <div className="onboarding-field">
                  <span className="onboarding-field-label">Connect auth wallet</span>
                  <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ flex: 1 }}
                      disabled={walletAuthConnecting !== null}
                      onClick={() => void handleConnectAuthWallet("ethereum")}
                    >
                      {walletAuthConnecting === "ethereum" ? "Connecting..." : "Ethereum (MetaMask / Rabby)"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ flex: 1 }}
                      disabled={walletAuthConnecting !== null}
                      onClick={() => void handleConnectAuthWallet("solana")}
                    >
                      {walletAuthConnecting === "solana" ? "Connecting..." : "Solana (Phantom / Solflare)"}
                    </button>
                  </div>
                  {walletAuthConnection && (
                    <p className="onboarding-field-status" style={{ marginTop: "8px" }}>
                      Connected {walletAuthConnection.providerName} ({walletAuthConnection.chain}):{" "}
                      <code>
                        {walletAuthConnection.address.slice(0, 8)}…{walletAuthConnection.address.slice(-6)}
                      </code>
                    </p>
                  )}
                </div>
              </div>
            ) : wizardMethod === "seed" ? (
              <div className="onboarding-card">
                <div className="onboarding-field">
                  <label className="onboarding-field-label" htmlFor="onboarding-seed-name">
                    Wallet name
                  </label>
                  <input
                    id="onboarding-seed-name"
                    type="text"
                    className="input"
                    placeholder="Seed Wallet"
                    value={walletName}
                    onChange={(e) => setWalletName(e.target.value)}
                  />
                </div>
                <SegmentedControl
                  label="Create or import"
                  options={SEED_MODE_OPTIONS}
                  value={seedMode}
                  onSelect={(mode) => {
                    setSeedMode(mode);
                    setError(null);
                  }}
                />
                {seedMode === "create" ? (
                  <div className="onboarding-field">
                    <RecoveryPhraseGrid phrase={generatedMnemonic} />
                    <div style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ flex: 1 }}
                        onClick={() => {
                          void navigator.clipboard?.writeText(generatedMnemonic);
                          setSeedCopied(true);
                          setTimeout(() => setSeedCopied(false), 1800);
                        }}
                      >
                        {seedCopied ? "Copied!" : "Copy phrase"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          setGeneratedMnemonic(generateMnemonic12());
                          setSeedBackedUpChecked(false);
                        }}
                      >
                        Regenerate
                      </button>
                    </div>
                    <label
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "8px",
                        fontSize: "12px",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={seedBackedUpChecked}
                        onChange={(e) => setSeedBackedUpChecked(e.target.checked)}
                      />
                      <span>I have written down my 12-word recovery phrase and understand it cannot be recovered if lost.</span>
                    </label>
                  </div>
                ) : (
                  <div className="onboarding-field">
                    <label className="onboarding-field-label" htmlFor="onboarding-seed-import">
                      Recovery phrase (12 or 24 words)
                    </label>
                    <textarea
                      id="onboarding-seed-import"
                      className="input"
                      rows={3}
                      placeholder="Enter your 12 or 24-word recovery phrase separated by spaces"
                      value={importMnemonicInput}
                      onChange={(e) => setImportMnemonicInput(e.target.value)}
                      style={{ fontFamily: "monospace", resize: "vertical" }}
                    />
                    {importMnemonicInput.trim().length > 0 && (
                      <p
                        className="onboarding-field-status"
                        data-tone={validateMnemonicPhrase(importMnemonicInput) ? "success" : "danger"}
                      >
                        {validateMnemonicPhrase(importMnemonicInput)
                          ? "Valid BIP-39 recovery phrase"
                          : "Enter a valid 12 or 24-word BIP-39 recovery phrase"}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <DetailsStep
                method={wizardMethod}
                walletName={walletName}
                email={email}
                onWalletName={setWalletName}
                onEmail={setEmail}
              />
            )
          )}

          {wizardStep === 2 && (
            <div className="onboarding-card">
              <PasswordFields
                password={password}
                confirm={confirmPassword}
                onPassword={setPassword}
                onConfirm={setConfirmPassword}
              />
            </div>
          )}

          <div className="onboarding-nav">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={goBack}
            >
              Back
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={nextDisabled}
            >
              {onLastStep
                ? wizardMethod === "passkey"
                  ? "Create with passkey"
                  : wizardMethod === "email"
                    ? "Email me a code"
                    : wizardMethod === "seed"
                      ? seedMode === "create"
                        ? "Create wallet"
                        : "Import wallet"
                      : "Connect wallet"
                : "Continue"}
            </button>
          </div>
        </form>
      )}

      {wizardStep === 0 && (
        <p className="onboarding-fineprint">
          A new wallet is created with a passkey or email. Arch's servers
          hold no signing keys.
        </p>
      )}

      {wizardStep === 0 && createChoice && <RecoveryDisclosure />}
    </div>
  );
}

// ── Step components ──────────────────────────────────────────
//
// Kept inline in this file because they share state with the
// parent's controlled inputs and lifting them out would just
// add prop-drilling without re-use elsewhere.

interface ExternalProviderStepProps {
  selected: ExternalWalletProvider | null;
  walletName: string;
  onWalletName: (v: string) => void;
  onSelect: (provider: ExternalWalletProvider) => void;
}

function ExternalProviderStep({
  selected,
  walletName,
  onWalletName,
  onSelect,
}: ExternalProviderStepProps) {
  const pointerGlow = usePointerGlow();
  return (
    <div className="onboarding-card">
      <div className="onboarding-field">
        <label className="onboarding-field-label" htmlFor="onboarding-account-label">
          Account label
        </label>
        <input
          id="onboarding-account-label"
          className="input"
          type="text"
          value={walletName}
          onChange={(e) => onWalletName(e.target.value)}
          placeholder="e.g. My Xverse Wallet"
          aria-describedby="onboarding-account-label-hint"
          autoFocus
        />
        <p id="onboarding-account-label-hint" className="onboarding-field-hint">
          This only labels the linked wallet inside Arch Wallet.
        </p>
      </div>

      <div className="onboarding-divider" />

      <div className="onboarding-choice">
        {(Object.keys(externalWalletAdapters) as ExternalWalletProvider[]).map((provider) => {
          const adapter = externalWalletAdapters[provider];
          return (
            <button
              key={provider}
              type="button"
              className="onboarding-choice-card"
              aria-pressed={selected === provider}
              data-selected={selected === provider ? "true" : "false"}
              onClick={() => onSelect(provider)}
              {...pointerGlow}
            >
              <span className="onboarding-choice-card-icon" aria-hidden="true">
                {adapter.label.slice(0, 1)}
              </span>
              <div className="onboarding-choice-card-body">
                <p className="onboarding-choice-card-title">{adapter.label}</p>
                <p className="onboarding-choice-card-sub">
                  You'll sign a message to prove ownership. Funds stay in your
                  existing wallet.
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface DetailsStepProps {
  method: WizardMethod;
  walletName: string;
  email: string;
  onWalletName: (v: string) => void;
  onEmail: (v: string) => void;
}

function DetailsStep({
  method,
  walletName,
  email,
  onWalletName,
  onEmail,
}: DetailsStepProps) {
  return (
    <div className="onboarding-card">
      <div className="onboarding-field">
        <label className="onboarding-field-label" htmlFor="onboarding-wallet-name">
          Wallet name
        </label>
        <input
          id="onboarding-wallet-name"
          className="input"
          type="text"
          value={walletName}
          onChange={(e) => onWalletName(e.target.value)}
          placeholder="e.g. My Daily Wallet"
          aria-describedby="onboarding-wallet-name-hint"
          autoFocus
        />
        <p id="onboarding-wallet-name-hint" className="onboarding-field-hint">
          Just a label so you can tell wallets apart. You can rename
          it any time.
        </p>
      </div>

      <div className="onboarding-divider" />

      <div className="onboarding-field">
        <label className="onboarding-field-label" htmlFor="onboarding-email">
          {method === "email" ? "Email" : "Recovery email"}
        </label>
        <input
          id="onboarding-email"
          className="input"
          type="email"
          value={email}
          onChange={(e) => onEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          aria-describedby="onboarding-email-hint"
        />
        <p id="onboarding-email-hint" className="onboarding-field-hint">
          {method === "email"
            ? "Required - codes sent here approve signing and recover this wallet."
            : "Required. We'll send a code to confirm this address before it can recover the wallet."}
        </p>
      </div>
    </div>
  );
}

