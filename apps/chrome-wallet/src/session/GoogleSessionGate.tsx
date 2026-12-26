/**
 * Opens the signing session of a Google wallet. Shown by
 * `SessionBootstrapper` in the places an email wallet would ask for a
 * code: the session ended, or an action needs a fresh sign-in.
 *
 * Nothing opens until the button is pressed, so a Google window never
 * appears on its own over a site the person is looking at.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { WalletAccount } from "../state/types";
import { log } from "../utils/log";
import ArchIcon from "../components/ArchIcon";
import ErrorBanner from "../components/ErrorBanner";
import RecoverViaEmailCta from "../components/RecoverViaEmailCta";
import { describeGoogleFailure, openGoogleSession, signInWithGoogle } from "./google-sign-in";

interface Props {
  account: WalletAccount;
  onReady: () => void;
  onCancel: () => void;
}

export default function GoogleSessionGate({ account, onReady, onCancel }: Props) {
  const [waiting, setWaiting] = useState<"google" | "hub" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Chrome can't close Google's window for us, so an attempt that was
  // cancelled may still answer. Only the current one may act on it.
  const attemptRef = useRef(0);
  useEffect(() => () => void (attemptRef.current += 1), []);

  const signIn = useCallback(async () => {
    const attempt = ++attemptRef.current;
    const current = () => attemptRef.current === attempt;
    setError(null);
    setWaiting("google");
    try {
      const signedIn = await signInWithGoogle({
        loginHint: account.recoveryEmail,
        onGoogleAnswer: () => {
          if (current()) setWaiting("hub");
          return current();
        },
      });
      if (!current()) return;
      await openGoogleSession(account, signedIn);
      if (!current()) return;
      setWaiting(null);
      onReady();
    } catch (err) {
      if (!current()) return;
      log.warn("google-session.failed", { accountId: account.id, error: err instanceof Error ? err.name : "unknown" });
      setError(describeGoogleFailure(err).message);
      setWaiting(null);
    }
  }, [account, onReady]);

  return (
    <div className="onboarding">
      <div className="onboarding-logo">
        <ArchIcon size={56} color="var(--color-brand)" label="Arch" />
      </div>
      <h1 className="onboarding-title">Continue with Google</h1>
      <p className="onboarding-sub">
        {account.recoveryEmail
          ? `Sign in as ${account.recoveryEmail} to approve with this wallet.`
          : "Sign in with the Google account this wallet uses to approve with it."}
      </p>

      {error && <ErrorBanner message={error} />}

      <div className="onboarding-actions">
        <button
          type="button"
          className="btn btn-primary btn-full"
          onClick={() => void signIn()}
          disabled={waiting !== null}
        >
          {waiting === "google"
            ? "Waiting for Google..."
            : waiting === "hub"
              ? "Opening your wallet..."
              : "Continue with Google"}
        </button>
        <button type="button" className="btn btn-secondary btn-full" onClick={onCancel}>
          Cancel
        </button>
      </div>

      <div style={{ marginTop: 12 }}>
        <RecoverViaEmailCta
          variant="link"
          pinToActiveAccount
          hubUserId={account.hubUserId}
          resourceId={account.turnkeyResourceId}
          label="Can't use Google? Use an email code"
          title="Open this wallet with a code sent to its email"
        />
      </div>
    </div>
  );
}
