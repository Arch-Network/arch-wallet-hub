import type { ReactNode } from "react";
import GoogleMark from "../../components/GoogleMark";
import { usePointerGlow } from "../../components/motion/usePointerGlow";

export type CreateMethod = "passkey" | "email" | "google" | "wallet" | "seed";

const ICON_PROPS = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function ChoiceCard({
  icon,
  title,
  badge,
  sub,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  badge?: string;
  sub: string;
  onClick: () => void;
}) {
  const pointerGlow = usePointerGlow();
  return (
    <button type="button" className="onboarding-choice-card" onClick={onClick} {...pointerGlow}>
      <span className="onboarding-choice-card-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="onboarding-choice-card-body">
        <p className="onboarding-choice-card-title">
          {title}
          {badge && <span className="onboarding-choice-card-badge">{badge}</span>}
        </p>
        <p className="onboarding-choice-card-sub">{sub}</p>
      </div>
    </button>
  );
}

interface IntentStepProps {
  onCreate: () => void;
  /** Creates a wallet or opens the one this Google account has. */
  onGoogle: () => void;
  onConnect: () => void;
  /** Routes to /recover, which adds this device to an existing wallet. */
  onRestore: () => void;
}

/** First question: what the user is here to do, before how they sign. */
export function IntentStep({ onCreate, onGoogle, onConnect, onRestore }: IntentStepProps) {
  return (
    <div className="onboarding-choice onboarding-choice-stagger">
      <ChoiceCard
        icon={
          <svg {...ICON_PROPS}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v8" />
            <path d="M8 12h8" />
          </svg>
        }
        title="Create a new wallet"
        sub="A new Bitcoin and Arch wallet that you approve with a passkey or an email code."
        onClick={onCreate}
      />
      <ChoiceCard
        icon={<GoogleMark />}
        title="Continue with Google"
        sub="Open your Arch wallet with your Google account, or create one if you don't have one yet."
        onClick={onGoogle}
      />
      <ChoiceCard
        icon={
          <svg {...ICON_PROPS}>
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M7 9h10" />
            <path d="M7 13h6" />
            <path d="M17 16l2 2 3-4" />
          </svg>
        }
        title="Connect an existing wallet"
        sub="Use Xverse, UniSat, or Phantom. You approve in that wallet; no seed phrase is needed."
        onClick={onConnect}
      />
      <ChoiceCard
        icon={
          <svg {...ICON_PROPS}>
            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
            <path d="M10 17l5-5-5-5" />
            <path d="M15 12H3" />
          </svg>
        }
        title="Restore an Arch wallet"
        sub="Already use Arch on another device? Verify your recovery email to add this one."
        onClick={onRestore}
      />
    </div>
  );
}

interface CreateMethodStepProps {
  onPick: (method: CreateMethod) => void;
  onBack: () => void;
}

/** Inside Create: how transactions are approved. Unlock is a local password either way. */
export function CreateMethodStep({ onPick, onBack }: CreateMethodStepProps) {
  return (
    <>
      <div className="onboarding-choice onboarding-choice-stagger">
        <ChoiceCard
          icon={
            <svg {...ICON_PROPS}>
              <path d="M12 11v4a3 3 0 0 0 3 3" />
              <path d="M8 8a4 4 0 0 1 8 0v5" />
              <path d="M4 12a8 8 0 0 1 16 0v3" />
              <path d="M9 21a8 8 0 0 0 3-6" />
            </svg>
          }
          title="Passkey"
          badge="Recommended"
          sub="Approve with Face ID, Touch ID, or a password manager. Recover with your email if you lose it."
          onClick={() => onPick("passkey")}
        />
        <ChoiceCard
          icon={<GoogleMark />}
          title="Google"
          sub="Approve by signing in with Google. An email code recovers the wallet if you can't."
          onClick={() => onPick("google")}
        />
        <ChoiceCard
          icon={
            <svg {...ICON_PROPS}>
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="m3 7 9 6 9-6" />
            </svg>
          }
          title="Email"
          sub="Approve with a code sent to your email. For devices without passkey support."
          onClick={() => onPick("email")}
        />
        <ChoiceCard
          icon={
            <svg {...ICON_PROPS}>
              <rect x="2" y="6" width="20" height="12" rx="2" />
              <path d="M16 12h2" />
              <path d="M6 6V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2" />
            </svg>
          }
          title="Ethereum or Solana wallet"
          sub="Approve with MetaMask, Rabby, Phantom, or Solflare. No email or passkey needed."
          onClick={() => onPick("wallet")}
        />
        <ChoiceCard
          icon={
            <svg {...ICON_PROPS}>
              <path d="M12 2L4 6v6c0 5.5 3.8 10 8 11 4.2-1 8-5.5 8-11V6l-8-4z" />
              <path d="M9 12h6" />
              <path d="M12 9v6" />
            </svg>
          }
          title="Recovery phrase (12 words)"
          sub="Create a new 12-word phrase or import an existing one. Stored locally, no email or passkey needed."
          onClick={() => onPick("seed")}
        />
      </div>
      <button type="button" className="link-btn onboarding-intent-back" onClick={onBack}>
        Back
      </button>
    </>
  );
}
