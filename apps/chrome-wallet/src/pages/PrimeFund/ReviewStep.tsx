import type { ReactNode } from "react";
import ErrorBanner from "../../components/ErrorBanner";
import type { WalletAccount } from "../../state/types";
import { signerInfo } from "../../wallets/capabilities";

interface ReviewStepProps {
  account: WalletAccount;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onBack: () => void;
  children: ReactNode;
}

/** The last screen before the worker signs. Nothing is signed without the button here. */
export default function ReviewStep({ account, busy, error, onConfirm, onBack, children }: ReviewStepProps) {
  const signer = signerInfo(account);
  return (
    <div className="prime-fund-step" data-testid="prime-fund-review">
      {children}
      {error && <ErrorBanner message={error} />}
      <div className="prime-fund-buttons">
        <button type="button" className="btn btn-secondary" onClick={onBack} disabled={busy}>
          Back
        </button>
        <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
          {busy ? (signer.external ? `Waiting for ${signer.label}…` : "Signing…") : signer.external ? signer.approveLabel : "Confirm and sign"}
        </button>
      </div>
    </div>
  );
}
