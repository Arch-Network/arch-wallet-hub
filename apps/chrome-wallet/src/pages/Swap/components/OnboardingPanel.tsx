/**
 * What stands between this account and its first swap, as a short note
 * under the form. The page's main button runs the setup, so the form stays
 * in place and there is one button to press.
 *
 * Owns no state: it reads what `useArchOnboarding` reports.
 */
import type { OnboardingPhase, SwapAccountReadiness } from "@arch/swap-engine";

import { labelForPhase, type OnboardingStatus } from "../../../hooks/useArchOnboarding";
import type { NetworkId } from "../../../state/types";
import type { SignerInfo } from "../../../wallets/capabilities";
import ErrorBanner from "../../../components/ErrorBanner";

type Props = {
  status: OnboardingStatus;
  readiness: SwapAccountReadiness | null;
  phase: OnboardingPhase | null;
  error: string | null;
  isInitializing: boolean;
  network: NetworkId;
  /** Who approves for the active account: the copy names that signer. */
  signer: SignerInfo;
};

const ALL_PHASES: OnboardingPhase[] = [
  "checking-account",
  "creating-account",
  "verifying-account",
  "checking-token-accounts",
  "creating-token-accounts",
  "verifying-token-accounts",
];

/** Mainnet accounts are created and funded in Arch Prime; the wallet can't do it. */
export function needsArchPrime(readiness: SwapAccountReadiness | null, network: NetworkId): boolean {
  return network === "mainnet" && !!readiness && !readiness.eligibility.eligible;
}

/** How this account approves one transaction, as a step label. */
function approvalStep(signer: SignerInfo): string {
  if (signer.kind === "passkey") return "sign with passkey";
  if (signer.kind === "email") return "approve by email code";
  return `approve in ${signer.label}`;
}

function describeSetup(r: SwapAccountReadiness | null, network: NetworkId): string {
  if (!r) return "Opens your Arch account and its token accounts.";
  if (!r.eligibility.eligible) {
    const { reason } = r.eligibility;
    if (network === "mainnet") {
      return reason === "underfunded"
        ? "Your Arch account needs more ARCH to pay network fees. Add some in Arch Prime, then come back."
        : "Open your Arch account in Arch Prime, then come back to swap.";
    }
    if (reason === "underfunded") return "Tops up your Arch account so it can pay network fees.";
    if (reason === "wrong_owner") return "Your Arch account was created with the wrong owner. This requests a new one.";
    return r.missingAtas.length > 0
      ? "Opens your Arch account and the token accounts swaps use."
      : "Opens your Arch account.";
  }
  return "Opens the token accounts swaps use.";
}

function approvalHint(r: SwapAccountReadiness | null, signer: SignerInfo): string {
  const count = r ? (r.eligibility.eligible ? 0 : 1) + (r.missingAtas.length > 0 ? 1 : 0) : null;
  if (count === 0) return "Nothing to approve.";
  // One emailed code opens a signing session that covers both steps.
  if (signer.kind === "email") return "You may be asked for a code sent to your email.";
  const times = count === null ? "up to two times" : count === 1 ? "once" : "twice";
  return signer.kind === "passkey" ? `You sign with your passkey ${times}.` : `You approve ${times} in ${signer.label}.`;
}

export function OnboardingPanel({ status, readiness, phase, error, isInitializing, network, signer }: Props) {
  if (!isInitializing && status !== "needs-onboarding" && status !== "error") return null;

  if (isInitializing) {
    const step = phase ? ALL_PHASES.indexOf(phase) + 1 : 0;
    return (
      <div className="swap-setup" role="status">
        <div className="swap-setup-title">
          Setting up swaps{step > 0 ? ` · step ${step} of ${ALL_PHASES.length}` : ""}
        </div>
        <div className="swap-setup-copy">{phase ? labelForPhase(phase, approvalStep(signer)) : "Starting…"}</div>
        <div className="swap-setup-bar" aria-hidden="true">
          <span style={{ width: `${(step / ALL_PHASES.length) * 100}%` }} />
        </div>
      </div>
    );
  }

  if (status === "error" && !readiness) {
    return (
      <div className="swap-setup">
        <div className="swap-setup-title">Couldn&apos;t check your Arch account</div>
        {error && <ErrorBanner message={error} />}
      </div>
    );
  }

  return (
    <div className="swap-setup">
      <div className="swap-setup-title">One-time setup before your first swap</div>
      <div className="swap-setup-copy">
        {describeSetup(readiness, network)}
        {!needsArchPrime(readiness, network) && ` ${approvalHint(readiness, signer)}`}
      </div>
      {error && <ErrorBanner message={error} />}
    </div>
  );
}
