import { useState, useCallback, useRef, useEffect } from "react";
import ForgotPasswordHelp from "../../components/ForgotPasswordHelp";
import { hasRecoverableAccountHint, hasSeedWalletHint } from "../../state/account-hints";
import ErrorBanner from "../../components/ErrorBanner";

interface UnlockProps {
  /** Called when the user submits a password. Throws on bad password. */
  onUnlock: (password: string) => Promise<void>;
}

export default function Unlock({ onUnlock }: UnlockProps) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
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

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!password) return;
      setLoading(true);
      setError(null);
      try {
        await onUnlock(password);
      } catch (err: any) {
        const msg = err?.name === "WrongPasswordError" ? "Incorrect password" : err?.message || "Failed to unlock";
        setError(msg);
        setPassword("");
        setTimeout(() => inputRef.current?.focus(), 0);
      } finally {
        setLoading(false);
      }
    },
    [password, onUnlock],
  );

  return (
    <div className="onboarding">
      <div className="onboarding-logo">
        <img src="/arch-mark-orange.svg" alt="Arch" className="brand-swap-light" style={{ width: 64, height: 64 }} />
        <img src="/arch-mark-white.svg" alt="Arch" className="brand-swap-dark" style={{ width: 64, height: 64 }} />
      </div>
      <h1 className="onboarding-title">Welcome back</h1>
      <p className="onboarding-sub">Enter your password to unlock the wallet.</p>

      {error && (
        <ErrorBanner message={error} id="unlock-error" />
      )}

      <form onSubmit={handleSubmit} style={{ width: "100%" }}>
        <div style={{ marginBottom: 12, textAlign: "left" }}>
          <label
            className="input-label"
            htmlFor="unlock-password"
            style={{ display: "block", marginBottom: 4 }}
          >
            Password
          </label>
          <input
            ref={inputRef}
            id="unlock-password"
            className="input"
            type="password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "unlock-error" : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Your password"
            autoComplete="current-password"
            disabled={loading}
            style={{ width: "100%", boxSizing: "border-box" }}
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
