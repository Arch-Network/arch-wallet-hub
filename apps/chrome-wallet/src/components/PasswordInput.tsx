import { forwardRef, useState, type InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className">;

/**
 * A wallet password field with an eye button that shows what was typed.
 * `style` positions the whole field; everything else goes to the input.
 */
const PasswordInput = forwardRef<HTMLInputElement, Props>(function PasswordInput({ style, ...props }, ref) {
  const [isShown, setIsShown] = useState(false);
  return (
    <span className="password-field" style={style}>
      {/* While shown it is a text field, which browsers would spell-check and correct. */}
      <input
        {...props}
        ref={ref}
        className="input"
        type={isShown ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <button
        type="button"
        className="password-eye"
        aria-label={isShown ? "Hide password" : "Show password"}
        aria-pressed={isShown}
        disabled={props.disabled}
        // Keeps the focus in the field.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setIsShown(!isShown)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {isShown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
});

export default PasswordInput;
