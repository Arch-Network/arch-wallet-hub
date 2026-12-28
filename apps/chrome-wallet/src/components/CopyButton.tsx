import { useState, useCallback } from "react";

function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="copy-check" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--color-positive)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12l5 5L20 6" pathLength={1} />
    </svg>
  );
}

interface CopyButtonProps {
  text: string;
  className?: string;
  label?: string;
  /** Show only the icon; `label` becomes the accessible name. */
  iconOnly?: boolean;
}

export default function CopyButton({ text, className = "", label, iconOnly }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // fallback
    }
  }, [text]);

  return (
    <>
      <button
        className={`copy-btn${className ? ` ${className}` : ""}`}
        onClick={handleCopy}
        title={copied ? "Copied" : iconOnly && label ? label : "Copy"}
        aria-label={iconOnly || !label ? label ?? "Copy" : undefined}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        {label && !iconOnly && <span className="copy-btn-label">{copied ? "Copied" : label}</span>}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}
