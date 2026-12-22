import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { buildExplorerUrl } from "../../utils/notifications";

interface ResultStepProps {
  tone: "sent" | "unknown";
  title: string;
  txid?: string | null;
  /** Given for a send that may not have gone through: the user has checked it. */
  onDismiss?: () => void;
  children: ReactNode;
}

export default function ResultStep({ tone, title, txid, onDismiss, children }: ResultStepProps) {
  const navigate = useNavigate();
  return (
    <div className={`card prime-fund-result ${tone}`} role="status" data-testid={`prime-fund-${tone}`}>
      <h2 className="prime-fund-result-title">{title}</h2>
      <div className="prime-fund-result-body">{children}</div>
      {txid && (
        <a
          className="prime-empty-link"
          href={buildExplorerUrl({ kind: "btc", txid, network: "mainnet" })}
          target="_blank"
          rel="noopener noreferrer"
        >
          View Bitcoin transaction
        </a>
      )}
      <button
        type="button"
        className="btn btn-primary btn-full"
        onClick={() => navigate("/prime", { state: { watchBridge: true } })}
      >
        View bridge activity
      </button>
      {onDismiss && (
        <button type="button" className="btn btn-secondary btn-full" onClick={onDismiss}>
          I've checked, dismiss
        </button>
      )}
    </div>
  );
}
