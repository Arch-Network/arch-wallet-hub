import { useState, useCallback, useRef, useEffect } from "react";
import ForgotPasswordHelp from "../../components/ForgotPasswordHelp";
import { hasRecoverableAccountHint, hasSeedWalletHint } from "../../state/account-hints";
import ErrorBanner from "../../components/ErrorBanner";
import ArchLogoAnimated from "../../components/ArchLogoAnimated";
import SignalFieldCanvas from "../../components/motion/SignalFieldCanvas";
import PasswordInput from "../../components/PasswordInput";

interface UnlockProps {
  /** Called when the user submits a password. Throws on bad password. */
  onUnlock: (password: string) => Promise<void>;
}

const WRONG_PASSWORD_MESSAGE = "That password didn't match. Check it and try again.";
const MAX_KEPT_FAILURES = 5;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function restartAnimationClass(el: HTMLElement | null, className: string): void {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
}

export default function Unlock({ onUnlock }: UnlockProps) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [maskKey, setMaskKey] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ringRef = useRef<HTMLSpanElement | null>(null);
  const failuresRef = useRef(0);
  // `null` while we're still reading the public hints: the footer stays
  // empty until then so the wrong advice never flashes up.
  const [hints, setHints] = useState<{ canRecoverViaEmail: boolean; hasSeedWallet: boolean | null } | null>(null);

  const wipePassword = useCallback(() => {
    setPassword("");
    setMaskKey((key) => key + 1);
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([hasRecoverableAccountHint(), hasSeedWalletHint()]).then(([canRecoverViaEmail, hasSeedWallet]) => {
      if (!cancelled) setHints({ canRecoverViaEmail, hasSeedWallet });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") wipePassword();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", wipePassword);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", wipePassword);
      wipePassword();
    };
  }, [wipePassword]);

  const handlePasswordChange = useCallback((value: string) => {
    setPassword(value);
    restartAnimationClass(ringRef.current, "is-pulsing");
  }, []);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!password) return;
      setLoading(true);
      setError(null);
      setShaking(false);
      try {
        await onUnlock(password);
        failuresRef.current = 0;
      } catch (err: any) {
        const wrongPassword = err?.name === "WrongPasswordError";
        const lockout = /lock(ed|out)/i.test(String(err?.name ?? "")) || /lock(ed|out)/i.test(String(err?.message ?? ""));
        const msg = wrongPassword ? WRONG_PASSWORD_MESSAGE : err?.message || "Failed to unlock";
        setError(msg);
        if (wrongPassword) failuresRef.current += 1;
        if (!wrongPassword || lockout || failuresRef.current >= MAX_KEPT_FAILURES) {
          wipePassword();
        } else {
          setMaskKey((key) => key + 1);
          setTimeout(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
          }, 0);
        }
        if (!prefersReducedMotion()) setShaking(true);
        if (!wrongPassword || lockout || failuresRef.current >= MAX_KEPT_FAILURES) {
          setTimeout(() => inputRef.current?.focus(), 0);
        }
      } finally {
        setLoading(false);
      }
    },
    [password, onUnlock, wipePassword],
  );

  return (
    <div className="onboarding unlock">
      <SignalFieldCanvas />
      <div className="onboarding-logo unlock-logo-stage">
        <span
          ref={ringRef}
          className="unlock-logo-ring"
          aria-hidden="true"
          onAnimationEnd={(e) => e.currentTarget.classList.remove("is-pulsing")}
        />
        <span className="unlock-brand-mark">
          <ArchLogoAnimated wordmark={false} />
        </span>
      </div>
      <h1 className="onboarding-title">Welcome back</h1>
      <p className="onboarding-sub">You'll use this password to open Arch Wallet on this device.</p>

      <div
        className={`unlock-vault-card${error ? " has-error" : ""}${shaking ? " is-error-shake" : ""}`}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && e.animationName === "unlock-vault-border-flash") {
            setShaking(false);
          }
        }}
      >
        {error && <ErrorBanner message={error} id="unlock-error" />}

        <form onSubmit={handleSubmit} style={{ width: "100%" }}>
          <div className="unlock-vault-field">
            <label className="input-label" htmlFor="unlock-password">
              Password
            </label>
            <PasswordInput
              ref={inputRef}
              id="unlock-password"
              maskKey={maskKey}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "unlock-error" : undefined}
              value={password}
              onChange={(e) => handlePasswordChange(e.target.value)}
              placeholder="Your password"
              autoComplete="current-password"
              disabled={loading}
            />
          </div>

          <div className="onboarding-actions">
            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={loading || !password}
            >
              {loading ? "Unlocking..." : "Unlock"}
            </button>
          </div>
        </form>
      </div>

      <div
        style={{
          marginTop: 20,
          paddingTop: 16,
          borderTop: "1px solid var(--border-primary)",
          width: "100%",
          textAlign: "center",
        }}
      >
        {hints && <ForgotPasswordHelp {...hints} />}
      </div>
    </div>
  );
}
