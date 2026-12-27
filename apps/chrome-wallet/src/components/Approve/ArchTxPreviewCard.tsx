import type { ArchTxPreview, PreviewAmount, PreviewStep } from "../../utils/arch-tx-preview";
import { AddressText } from "./TransferSummary";

const SIGN: Partial<Record<PreviewStep["tone"], string>> = { out: "\u2212", in: "+" };

function Amount({ amount, sign }: { amount: PreviewAmount; sign?: string }) {
  return (
    <span className="tx-step-amount">
      {sign}
      {amount.text}
      {amount.symbol ? ` ${amount.symbol}` : ""}
      {amount.raw && <span className="transfer-amount-tag">raw units</span>}
    </span>
  );
}

interface Props {
  preview: ArchTxPreview;
  /** "Testnet" or "Mainnet". */
  networkName: string;
  /** Whether that network has the block the transaction names; undefined while asking. */
  onNetwork: boolean | null | undefined;
  fee: { value: string; note?: string };
}

const NETWORK_NOTE = {
  asking: "Checking which network this is for\u2026",
  yes: "The transaction is only valid here.",
  no: "This network doesn't know the block the transaction names, so it won't run here.",
  unknown: "The wallet couldn't confirm which network this is for.",
};

/** Every step of an Arch transaction, read by the wallet from the bytes it signs. */
export default function ArchTxPreviewCard({ preview, networkName, onNetwork, fee }: Props) {
  const network = onNetwork === undefined ? "asking" : onNetwork === null ? "unknown" : onNetwork ? "yes" : "no";
  return (
    <div className="card transfer-summary tx-preview">
      <div className="transfer-summary-title">
        What this transaction does{preview.steps.length > 1 ? ` \u00b7 ${preview.steps.length} steps` : ""}
      </div>

      {/* A long list can hide a payment below the fold; this can't. */}
      {preview.steps.length > 1 && preview.leaving.length > 0 && (
        <div className="tx-leaving">
          <span className="input-label">Leaves your wallet{preview.complete ? "" : ", at least"}</span>
          {preview.leaving.map((amount, i) => (
            <Amount key={i} amount={amount} sign={SIGN.out} />
          ))}
        </div>
      )}

      <ol className="tx-steps">
        {preview.steps.map((step, i) => (
          <li key={i} className="tx-step" data-tone={step.tone}>
            <div className="tx-step-head">
              <span className="tx-step-title">{step.title}</span>
              {step.amount && <Amount amount={step.amount} sign={SIGN[step.tone]} />}
            </div>
            {step.rows.map((row, j) => (
              <div key={j} className="tx-step-row">
                <span className="input-label">{row.label}</span>
                <AddressText address={row.address} />
              </div>
            ))}
            {step.tone === "unread" && (
              <div className="transfer-note">The wallet can&apos;t read what this step does.</div>
            )}
            {step.note && <div className="transfer-note">{step.note}</div>}
          </li>
        ))}
      </ol>
      {preview.problem && <div className="approve-risk approve-risk-warn">{preview.problem}</div>}

      <div className="transfer-row">
        <div className="transfer-row-head">
          <span className="input-label">Network fee</span>
          <span className="transfer-row-amount">{fee.value}</span>
        </div>
        {fee.note && <div className="transfer-note">{fee.note}</div>}
      </div>
      <div className="transfer-row">
        <div className="transfer-row-head">
          <span className="input-label">Network</span>
          <span className="transfer-row-amount">{networkName}</span>
        </div>
        <div className="transfer-note">{NETWORK_NOTE[network]}</div>
      </div>
    </div>
  );
}
