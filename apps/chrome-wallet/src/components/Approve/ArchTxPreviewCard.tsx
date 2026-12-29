import type { ReactNode } from "react";
import type { ArchTxPreview, PreviewAmount, PreviewStep } from "../../utils/arch-tx-preview";
import { AddressText } from "./TransferSummary";

const SIGN: Partial<Record<PreviewStep["tone"], string>> = { out: "\u2212", in: "+" };
const BOUND = { min: "at least ", max: "up to " };

function Amount({ amount, sign, tone }: { amount: PreviewAmount; sign?: string; tone?: "in" }) {
  return (
    <span className="tx-step-amount" data-tone={tone}>
      {amount.bound && <span className="tx-amount-bound">{BOUND[amount.bound]}</span>}
      {amount.open ? "" : sign}
      {amount.text}
      {amount.symbol && !amount.open ? ` ${amount.symbol}` : ""}
      {amount.later && <span className="tx-amount-bound"> {amount.later}</span>}
      {amount.raw && <span className="transfer-amount-tag">decimals unknown</span>}
    </span>
  );
}

function Total({ label, amounts, sign, tone }: { label: string; amounts: PreviewAmount[]; sign?: string; tone?: "in" }) {
  if (amounts.length === 0) return null;
  return (
    <div className="tx-total">
      <span className="input-label">{label}</span>
      {amounts.map((amount, i) => (
        <Amount key={i} amount={amount} sign={sign} tone={tone} />
      ))}
    </div>
  );
}

interface Props {
  preview: ArchTxPreview;
  /** "Testnet" or "Mainnet". */
  networkName: string;
  /** Whether that network can run the transaction; undefined while asking. */
  onNetwork: boolean | null | undefined;
  fee: { value: string; note?: ReactNode };
}

const NETWORK_NOTE = {
  asking: "Checking which network this is for\u2026",
  yes: "The transaction is only valid here.",
  no: "This network can't run it: the transaction was made for another one, or is out of date.",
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
      {preview.steps.length > 1 && (
        <div className="tx-totals">
          <Total label={`Leaves your wallet${preview.complete ? "" : ", at least"}`} amounts={preview.leaving} sign={SIGN.out} />
          {/* A step the wallet can't read could take it away again. */}
          {preview.complete && <Total label="You get" amounts={preview.arriving} sign={SIGN.in} tone="in" />}
          <Total label="You will owe" amounts={preview.owing} />
        </div>
      )}

      <ol className="tx-steps">
        {preview.steps.map((step, i) => (
          <li key={i} className="tx-step" data-tone={step.tone}>
            <div className="tx-step-head">
              <span className="tx-step-title">{step.title}</span>
              {step.amount && <Amount amount={step.amount} sign={SIGN[step.tone]} />}
            </div>
            {step.gets && (
              <div className="tx-step-head">
                <span className="input-label">You get</span>
                <Amount amount={step.gets} sign={SIGN.in} tone="in" />
              </div>
            )}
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
