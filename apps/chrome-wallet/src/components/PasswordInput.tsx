import {
  forwardRef,
  useEffect,
  useState,
  type InputHTMLAttributes,
} from "react";

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  /** Increment to force the field back to masked. */
  maskKey?: number;
};

/** Password field with an accessible show/hide toggle that never submits a form. */
const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  { className = "input", maskKey = 0, style, ...props },
  ref,
) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(false);
  }, [maskKey]);

  return (
    <div className="password-input">
      <input
        {...props}
        ref={ref}
        className={className}
        type={visible ? "text" : "password"}
        style={{ width: "100%", boxSizing: "border-box", ...style }}
      />
      <button
        type="button"
        className="password-input-toggle"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
      >
        {visible ? <EyeOffIcon /> : <EyeIcon />}
      </button>
    </div>
  );
});

export default PasswordInput;

export function PasswordLengthHint({
  password,
  id,
}: {
  password: string;
  id?: string;
}) {
  const met = password.length >= 8;
  return (
    <p id={id} className="onboarding-field-status password-length-hint" data-tone={met ? "success" : "muted"}>
      {met ? "✓ " : ""}At least 8 characters
    </p>
  );
}

function EyeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6A3 3 0 0 0 12 15a3 3 0 0 0 2.4-4.4" />
      <path d="M9.9 5.1A11 11 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 3.8" />
      <path d="M6.1 6.1C3.8 7.8 2 12 2 12s3.5 7 10 7c1.4 0 2.7-.3 3.9-.8" />
    </svg>
  );
}
