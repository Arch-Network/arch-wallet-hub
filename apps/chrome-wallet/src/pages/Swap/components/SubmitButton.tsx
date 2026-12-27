/**
 * Validation-aware submit button. Renders a context-appropriate label
 * (Connect / Enter amount / Loading quote / Insufficient balance /
 * Confirm swap / Signing...) so the button itself is the primary
 * error surface.
 */
import type { ReactNode } from "react";

export type SwapValidation =
  | { kind: "no-account" }
  /** The button runs the setup, opens Arch Prime when only it can, or checks again when the check failed. */
  | { kind: "needs-onboarding"; via: "wallet" | "prime" | "check"; running: boolean; failed: boolean }
  | { kind: "empty" }
  | { kind: "balance-loading" }
  | { kind: "balance-unavailable" }
  | { kind: "exceeds-balance"; available: number; symbol: string }
  | { kind: "quote-loading" }
  | { kind: "quote-failed"; message: string }
  | { kind: "custodial-unsupported" }
  | { kind: "watch-only" }
  /** A submitted swap hasn't resolved yet; block sending it twice. */
  | { kind: "swap-pending" }
  | { kind: "valid" };

type Props = {
  validation: SwapValidation;
  isSubmitting: boolean;
  onSubmit: () => void;
};

function labelFor(validation: SwapValidation, isSubmitting: boolean): ReactNode {
  if (isSubmitting) return "Signing…";
  switch (validation.kind) {
    case "no-account":
      return "Set up a wallet to swap";
    case "needs-onboarding":
      if (validation.running) return "Setting up…";
      if (validation.via === "prime") return "Open Arch Prime";
      if (validation.via === "check") return "Check again";
      return validation.failed ? "Try setup again" : "Set up swaps";
    case "empty":
      return "Enter an amount";
    case "balance-loading":
      return "Loading balance…";
    case "balance-unavailable":
      return "Balance unavailable";
    case "exceeds-balance":
      return `Insufficient ${validation.symbol}`;
    case "quote-loading":
      return "Loading quote…";
    case "quote-failed":
      return "Retry quote";
    case "custodial-unsupported":
      return "Email wallet swaps coming soon";
    case "watch-only":
      return "Watch-only wallet — read-only";
    case "swap-pending":
      return "Swap pending…";
    case "valid":
      return "Confirm swap";
  }
}

export function SubmitButton({ validation, isSubmitting, onSubmit }: Props) {
  const ready =
    validation.kind === "valid" ||
    validation.kind === "quote-failed" ||
    (validation.kind === "needs-onboarding" && !validation.running);
  const disabled = isSubmitting || !ready;
  return (
    <button
      type="button"
      className="btn btn-primary btn-full swap-submit"
      disabled={disabled}
      onClick={onSubmit}
    >
      {labelFor(validation, isSubmitting)}
    </button>
  );
}
