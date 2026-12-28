import { useEffect, useMemo, useRef, useState } from "react";
import PasswordInput from "../../components/PasswordInput";
import {
  analyzeMnemonicInput,
  parseMnemonicWords,
  suggestMnemonicWords,
} from "../../crypto/mnemonic-parse";

const PASTE_FALLBACK = "Press Cmd+V / Ctrl+V to paste";

interface SeedImportFieldProps {
  value: string;
  passphrase: string;
  onChange: (value: string) => void;
  onPassphrase: (value: string) => void;
}

/** Recovery-phrase import: paste, live word check, typo help, optional extra passphrase. */
export default function SeedImportField({
  value,
  passphrase,
  onChange,
  onPassphrase,
}: SeedImportFieldProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const analysis = useMemo(() => analyzeMnemonicInput(value), [value]);
  const currentWord = useMemo(() => {
    const words = parseMnemonicWords(value);
    if (/\s$/.test(value) || words.length === 0) return "";
    return words[words.length - 1] ?? "";
  }, [value]);
  const suggestions = useMemo(
    () => (currentWord && !analysis.valid ? suggestMnemonicWords(currentWord) : []),
    [analysis.valid, currentWord],
  );

  useEffect(() => {
    setActiveSuggestion(0);
  }, [currentWord]);

  const applySuggestion = (word: string) => {
    const words = parseMnemonicWords(value);
    if (words.length === 0) {
      onChange(`${word} `);
      return;
    }
    words[words.length - 1] = word;
    onChange(`${words.join(" ")} `);
    textareaRef.current?.focus();
  };

  const pasteFromClipboard = async () => {
    setPasteHint(null);
    try {
      const text = await navigator.clipboard.readText();
      onChange(text);
    } catch {
      textareaRef.current?.focus();
      setPasteHint(PASTE_FALLBACK);
    }
  };

  return (
    <div className="onboarding-field">
      <div className="seed-import-label-row">
        <label className="onboarding-field-label" htmlFor="onboarding-seed-import">
          Recovery phrase
        </label>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => void pasteFromClipboard()}>
          Paste
        </button>
      </div>
      <textarea
        ref={textareaRef}
        id="onboarding-seed-import"
        aria-describedby="onboarding-seed-import-hint"
        className="input"
        rows={3}
        placeholder="Paste or type your recovery phrase"
        value={value}
        onChange={(e) => {
          setPasteHint(null);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (suggestions.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveSuggestion((i) => (i + 1) % suggestions.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveSuggestion((i) => (i - 1 + suggestions.length) % suggestions.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            const pick = suggestions[activeSuggestion];
            if (!pick) return;
            e.preventDefault();
            applySuggestion(pick);
          }
        }}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        style={{ fontFamily: "monospace", resize: "vertical" }}
      />
      <p className="onboarding-field-hint" id="onboarding-seed-import-hint">
        Usually 12 or 24 words. 15, 18 and 21 words also work.
      </p>
      {pasteHint && (
        <p className="onboarding-field-hint" role="status">
          {pasteHint}
        </p>
      )}
      {analysis.words.length > 0 && (
        <div className="seed-import-words" aria-label="Recovery phrase words">
          {analysis.words.map((word, index) => {
            const bad = analysis.unknown.some((issue) => issue.index === index);
            return (
              <span key={`${word}-${index}`} className="seed-import-word" data-invalid={bad ? "true" : "false"}>
                {index + 1}. {word}
              </span>
            );
          })}
        </div>
      )}
      {value.trim().length > 0 && (
        <p className="onboarding-field-status" data-tone={analysis.valid ? "success" : analysis.unknown.length ? "danger" : "muted"}>
          {analysis.status}
        </p>
      )}
      {analysis.unknown[0] && (
        <p className="onboarding-field-hint">
          Did you mean {analysis.unknown[0].suggestions.slice(0, 3).join(", ") || "a word from the recovery list"}?
        </p>
      )}
      {suggestions.length > 0 && (
        <ul className="seed-import-suggestions" role="listbox" aria-label="Word suggestions">
          {suggestions.map((word, index) => (
            <li key={word}>
              <button
                type="button"
                className="seed-import-suggestion"
                data-active={index === activeSuggestion ? "true" : "false"}
                onClick={() => applySuggestion(word)}
              >
                {word}
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="seed-import-advanced">
        <summary>Advanced: extra passphrase</summary>
        <p className="onboarding-field-hint">
          Optional. Only fill this in if your wallet was created with an extra passphrase. You will need the same passphrase to restore it.
        </p>
        <PasswordInput
          id="onboarding-seed-passphrase"
          value={passphrase}
          onChange={(e) => onPassphrase(e.target.value)}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Extra passphrase"
        />
      </details>
    </div>
  );
}
