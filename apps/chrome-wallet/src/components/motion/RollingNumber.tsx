import type { CSSProperties } from "react";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export type RollingSlot =
  | { kind: "digit"; key: string; digit: number }
  | { kind: "static"; key: string; char: string };

/**
 * Tokenize a formatted numeric string into place-aligned slots so digits keep
 * stable React keys across value updates (e.g. "$99.50" -> "$100.00" rolls the
 * tens and ones slots rather than shifting indices left-to-right).
 */
export function tokenizeRollingValue(value: string): RollingSlot[] {
  const slots: RollingSlot[] = [];
  const runPattern = /\d[\d,]*(?:\.\d+)?/g;
  let lastIndex = 0;
  let runIndex = 0;
  let literalIndex = 0;

  for (const match of value.matchAll(runPattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      const prefix = value.slice(lastIndex, start);
      for (const ch of prefix) {
        slots.push({ kind: "static", key: `lit-${literalIndex++}`, char: ch });
      }
    }

    const token = match[0];
    const dotPos = token.indexOf(".");
    const intPart = dotPos === -1 ? token : token.slice(0, dotPos);
    const fracPart = dotPos === -1 ? "" : token.slice(dotPos + 1);

    // Count integer digits and separators from the right so ones = int-0, tens = int-1, etc.
    let intDigitsRemaining = 0;
    let sepsRemaining = 0;
    for (const ch of intPart) {
      if (ch >= "0" && ch <= "9") intDigitsRemaining++;
      else sepsRemaining++;
    }

    for (const ch of intPart) {
      if (ch >= "0" && ch <= "9") {
        const place = --intDigitsRemaining;
        slots.push({
          kind: "digit",
          key: `r${runIndex}-int-${place}`,
          digit: Number(ch),
        });
      } else {
        const sepIdx = --sepsRemaining;
        slots.push({
          kind: "static",
          key: `r${runIndex}-sep-${sepIdx}`,
          char: ch,
        });
      }
    }

    if (dotPos !== -1) {
      slots.push({ kind: "static", key: `r${runIndex}-dot`, char: "." });
      for (let i = 0; i < fracPart.length; i++) {
        const ch = fracPart[i]!;
        if (ch >= "0" && ch <= "9") {
          slots.push({
            kind: "digit",
            key: `r${runIndex}-frac-${i}`,
            digit: Number(ch),
          });
        } else {
          slots.push({
            kind: "static",
            key: `r${runIndex}-fstatic-${i}`,
            char: ch,
          });
        }
      }
    }

    runIndex++;
    lastIndex = start + token.length;
  }

  if (lastIndex < value.length) {
    const suffix = value.slice(lastIndex);
    for (const ch of suffix) {
      slots.push({ kind: "static", key: `lit-${literalIndex++}`, char: ch });
    }
  }

  return slots;
}

export interface RollingNumberProps {
  /** Formatted numeric string (e.g. "$1,234.56", "0.0425", "1 BTC ≈ 84,210 USDC"). */
  value: string;
  className?: string;
  as?: "span" | "div";
  /** Optional screen-reader override; defaults to `value`. */
  ariaLabel?: string;
}

/**
 * Vertical slot odometer for live balances and swap quotes.
 * Uses CSS `tabular-nums` reels with spring settling under `no-preference`
 * and instant snapping under `prefers-reduced-motion: reduce`.
 */
export default function RollingNumber({
  value,
  className,
  as = "span",
  ariaLabel,
}: RollingNumberProps) {
  const Tag = as;
  const hasDigits = /\d/.test(value);
  const rootClass = className ? `rolling-number ${className}` : "rolling-number";

  if (!hasDigits) {
    return (
      <Tag className={rootClass} data-rolling-value={value}>
        {value}
      </Tag>
    );
  }

  const slots = tokenizeRollingValue(value);

  return (
    <Tag className={rootClass} data-rolling-value={value}>
      <span className="sr-only">{ariaLabel ?? value}</span>
      <span className="rolling-number-reels" aria-hidden="true">
        {slots.map((slot) =>
          slot.kind === "digit" ? (
            <span className="rolling-digit" key={slot.key} data-digit={slot.digit}>
              <span
                className="rolling-digit-track"
                style={{ "--digit": slot.digit } as CSSProperties}
              >
                {DIGITS.map((d) => (
                  <span className="rolling-digit-cell" key={d}>
                    {d}
                  </span>
                ))}
              </span>
            </span>
          ) : (
            <span className="rolling-static" key={slot.key}>
              {slot.char === " " ? "\u00a0" : slot.char}
            </span>
          ),
        )}
      </span>
    </Tag>
  );
}
