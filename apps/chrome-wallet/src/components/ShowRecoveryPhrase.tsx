import { useEffect, useState, type FormEvent } from "react";
import { WrongPasswordError } from "../crypto/keystore-public";
import { walletStore } from "../state/wallet-store";
import { keepWalletWindowOpen } from "../utils/wallet-autoclose";
import ErrorBanner from "./ErrorBanner";
import RecoveryPhraseGrid from "./RecoveryPhraseGrid";
import PasswordInput from "./PasswordInput";

type View = { step: "closed" } | { step: "password" } | { step: "phrase"; phrase: string; passphrase: string | null };

/**
 * Shows a seed wallet's recovery phrase after the password is entered
 * again. Render it with `key={accountId}` so switching wallets drops the
 * phrase.
 */
export default function ShowRecoveryPhrase({ accountId }: { accountId: string }) {
  const [view, setView] = useState<View>({ step: "closed" });
  const [password, setPassword] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showing = view.step === "phrase";
  useEffect(() => (showing ? keepWalletWindowOpen() : undefined), [showing]);

  const close = () => {
    setView({ step: "closed" });
    setPassword("");
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || checking) return;
    setChecking(true);
    setError(null);
    try {
      const phrase = await walletStore.getLocalSeed(accountId, password);
      if (!phrase) throw new Error("No recovery phrase is stored for this wallet.");
      const passphrase = await walletStore.getLocalPassphrase(accountId, password);
      setView({ step: "phrase", phrase, passphrase });
    } catch (err) {
      setError(
        err instanceof WrongPasswordError
          ? "Incorrect password"
          : err instanceof Error
            ? err.message
            : "Couldn't read the recovery phrase.",
      );
    } finally {
      setPassword("");
      setChecking(false);
    }
  };

  if (view.step === "closed") {
    return (
      <button
        type="button"
        className="btn btn-secondary btn-full"
        style={{ marginTop: 12 }}
        onClick={() => setView({ step: "password" })}
      >
        Show recovery phrase
      </button>
    );
  }

  if (view.step === "password") {
    return (
      <form onSubmit={submit} style={{ marginTop: 12 }}>
        <p style={{ fontSize: 12, margin: "0 0 8px" }}>
          Anyone who sees this phrase can take everything in this wallet. Make sure nobody is watching your screen.
        </p>
        {error && <ErrorBanner message={error} id="show-phrase-error" />}
        <label className="input-label" htmlFor="show-phrase-password">
          Wallet password
        </label>
        <PasswordInput
          id="show-phrase-password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "show-phrase-error" : undefined}
          style={{ marginBottom: 8 }}
        />
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-sm btn-secondary" style={{ flex: 1 }} disabled={checking} onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            style={{ flex: 1 }}
            disabled={!password || checking}
          >
            {checking ? "Checking..." : "Show phrase"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div style={{ marginTop: 12 }}>
      <div className="input-label">Recovery phrase</div>
      <RecoveryPhraseGrid phrase={view.phrase} />
      {view.passphrase && (
        <p style={{ fontSize: 12, margin: "8px 0" }}>
          Extra passphrase: <code>{view.passphrase}</code>
        </p>
      )}
      <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "0 0 8px" }}>
        Write these words down in order and keep them offline. Never share them or type them into a website.
      </p>
      <button type="button" className="btn btn-secondary btn-full" onClick={close}>
        Hide recovery phrase
      </button>
    </div>
  );
}
