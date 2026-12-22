import { useId, useState, type FormEvent } from "react";
import { WrongPasswordError } from "../crypto/keystore-public";

interface Props {
  title: string;
  description: string;
  unit: string;
  inputMode: "decimal" | "numeric";
  /** The stored cap as text; "" when there is none. */
  value: string;
  /** undefined for no cap. Throws with what to tell the user. */
  parse: (text: string) => number | undefined;
  onSave: (cap: number | undefined, password: string) => Promise<void>;
}

/** One daily spend cap of a connected site. Changing it needs the wallet password. */
export default function SpendCapField({ title, description, unit, inputMode, value, parse, onSave }: Props) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  /** The cap waiting for the password. */
  const [pending, setPending] = useState<{ cap: number | undefined } | null>(null);
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const edit = (text: string) => {
    setDraft(text);
    setPending(null);
    setPassword("");
    setError(null);
    setSaved(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    try {
      if (!pending) {
        setPending({ cap: parse(draft) });
        return;
      }
      setSaving(true);
      await onSave(pending.cap, password);
      setPending(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(
        err instanceof WrongPasswordError
          ? "Incorrect password"
          : err instanceof Error
            ? err.message
            : "Couldn't save the cap.",
      );
    } finally {
      setPassword("");
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={title}
      style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border-primary)" }}
    >
      <label htmlFor={`${id}-cap`} style={{ fontSize: 12, fontWeight: 500 }}>
        {title}
      </label>
      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>{description}</div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input
          id={`${id}-cap`}
          type="text"
          inputMode={inputMode}
          className="input"
          value={draft}
          onChange={(e) => edit(e.target.value)}
          placeholder="No cap"
          style={{ flex: 1, fontSize: 12 }}
        />
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{unit}</span>
        {!pending && (
          <button
            type="submit"
            className={`btn btn-sm ${saved ? "btn-primary" : "btn-secondary"}`}
            disabled={!saved && draft.trim() === value}
          >
            {saved ? "Saved" : "Save"}
          </button>
        )}
      </div>
      {pending && (
        <div style={{ marginTop: 8 }}>
          <label className="input-label" htmlFor={`${id}-password`}>
            Wallet password
          </label>
          <input
            id={`${id}-password`}
            className="input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            style={{ width: "100%", boxSizing: "border-box", marginBottom: 8 }}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              style={{ flex: 1 }}
              disabled={saving}
              onClick={() => edit(value)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              style={{ flex: 1 }}
              disabled={!password || saving}
            >
              {saving ? "Checking..." : pending.cap === undefined ? "Remove cap" : "Save cap"}
            </button>
          </div>
        </div>
      )}
      {error && (
        <div
          id={`${id}-error`}
          role="alert"
          style={{ marginTop: 4, fontSize: 11, color: "var(--color-negative-text)" }}
        >
          {error}
        </div>
      )}
    </form>
  );
}
