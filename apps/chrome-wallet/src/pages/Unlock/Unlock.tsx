import { useState, useCallback, useRef, useEffect } from "react";
import ForgotPasswordHelp from "../../components/ForgotPasswordHelp";
import { hasRecoverableAccountHint, hasSeedWalletHint } from "../../state/account-hints";
import ErrorBanner from "../../components/ErrorBanner";
import ArchLogoAnimated from "../../components/ArchLogoAnimated";
import PasswordInput from "../../components/PasswordInput";
import SignalFieldCanvas from "../../components/motion/SignalFieldCanvas";

interface UnlockProps {
  /** Called when the user submits a password. Throws on bad password. */
  onUnlock: (password: string) => Promise<void>;
}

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
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ringRef = useRef<HTMLSpanElement | null>(null);
  // `null` while we're still reading the public hints: the footer stays
  // empty until then so the wrong advice never flashes up.
  const [hints, setHints] = useState<{ canRecoverViaEmail: boolean; hasSeedWallet: boolean | null } | null>(null);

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
      } catch (err: any) {
        const msg = err?.name === "WrongPasswordError" ? "Incorrect password" : err?.message || "Failed to unlock";
        setError(msg);
        setPassword("");
        if (!prefersReducedMotion()) setShaking(true);
        setTimeout(() => inputRef.current?.focus(), 0);
      } finally {
        setLoading(false);
      }
    },
    [password, onUnlock],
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
      <p className="onboarding-sub">Enter your password to unlock the wallet.</p>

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
