import { useEffect, useState } from "react";
import TransferSummary from "../../components/Approve/TransferSummary";
import ErrorBanner from "../../components/ErrorBanner";
import { formatBridgeStateLabel } from "../../prime/format";
import { funding } from "../../prime/funding-client";
import type { BtcWithdrawalPreview, BtcWithdrawalStatus } from "../../prime/funding-types";
import { ARCH_DECIMALS, formatBaseUnits, formatSatsAsBtc } from "../../utils/amount-display";
import { ARCH_BASE_FEE_PER_SIGNATURE } from "../../utils/arch-fee";
import { checkBtcAddress } from "../../utils/btc-address";
import { tryParseBtcAmountToSats } from "../../utils/send-amounts";
import AmountField from "./AmountField";
import BridgeNotice from "./BridgeNotice";
import type { FormProps } from "./PrimeFund";
import ResultStep from "./ResultStep";
import ReviewStep from "./ReviewStep";
import SummaryRow from "./SummaryRow";
import { useBridgeStatus } from "./useBridgeStatus";
import { useFundingFlow } from "./useFundingFlow";

const TRACK_INTERVAL_MS = 15_000;

/** Follows a withdrawal until its Bitcoin payout has a transaction. */
function useWithdrawalStatus(nonce: string | undefined): BtcWithdrawalStatus | null {
  const [status, setStatus] = useState<BtcWithdrawalStatus | null>(null);
  useEffect(() => {
    if (nonce === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const poll = async () => {
      const next = await funding.trackBtcWithdrawal(nonce).catch(() => null);
      if (!current) return;
      if (next) setStatus(next);
      if (!next?.payoutTxid) timer = setTimeout(poll, TRACK_INTERVAL_MS);
    };
    void poll();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [nonce]);
  return status;
}

export default function BtcWithdraw({ account, initial, onReviewing }: FormProps) {
  const { status, error: statusError, reload } = useBridgeStatus(funding.btcStatus);
  const flow = useFundingFlow<BtcWithdrawalPreview>(account, "withdraw", onReviewing);
  const [amount, setAmount] = useState(initial.amount);
  const [destination, setDestination] = useState(initial.to);
  const { step } = flow;
  const tracked = useWithdrawalStatus(
    step.name === "sent" && step.receipt.kind === "btc-withdrawal"
      ? step.receipt.nonce
      : step.name === "unknown"
        ? step.details.nonce
        : undefined,
  );

  if (flow.gate) return <>{flow.gate}</>;

  if (step.name === "review") {
    const { preview } = step;
    return (
      <ReviewStep
        account={account}
        busy={flow.busy}
        error={flow.error}
        onBack={flow.back}
        onConfirm={() => void flow.confirm(preview)}
      >
        <TransferSummary
          title="Withdraw from Arch Prime"
          amountLabel="You withdraw"
          amount={formatSatsAsBtc(preview.amountSats)}
          symbol="aBTC"
          amountNote="Burned from your Prime Main account and paid out as BTC."
          recipients={[
            { label: "From your Arch account", address: preview.fromArchAddress },
            { label: "To Bitcoin address", address: preview.destination },
          ]}
          fee={{
            value: preview.payoutFeeSats === null ? "Set at payout" : `About ${formatSatsAsBtc(preview.payoutFeeSats)} BTC`,
            note: `Taken from the payout, and never more than ${formatSatsAsBtc(preview.maxMinerFeeSats)} BTC.`,
          }}
        >
          <SummaryRow
            label="Arch fee"
            value={`${formatBaseUnits(ARCH_BASE_FEE_PER_SIGNATURE, ARCH_DECIMALS)} ARCH`}
            note="Plus a small ARCH deposit for the withdrawal's record."
          />
        </TransferSummary>
      </ReviewStep>
    );
  }

  if (step.name === "sent" || step.name === "unknown") {
    const sent = step.name === "sent" || tracked?.state != null;
    return (
      <ResultStep
        tone={sent ? "sent" : "unknown"}
        title={sent ? "Withdrawal submitted" : "This withdrawal may have been sent"}
        txid={tracked?.payoutTxid}
        onDismiss={step.name === "unknown" ? () => void flow.acknowledge() : undefined}
      >
        <p>
          {sent
            ? `The bridge pays ${formatSatsAsBtc(step.preview.amountSats)} BTC, less the payout fee, to your address.`
            : "The bridge didn't give a clear answer. The wallet keeps checking. Don't withdraw again until bridge activity or your aBTC balance shows what happened."}
        </p>
        <p data-testid="prime-fund-track">
          Status: <strong>{tracked?.state ? formatBridgeStateLabel(tracked.state) : "Waiting for the bridge"}</strong>
        </p>
      </ResultStep>
    );
  }

  const sats = tryParseBtcAmountToSats(amount);
  const checked = checkBtcAddress(destination, "mainnet");
  const blocked = status?.withdrawalBlock;
  const max = status?.abtcSats ? Math.min(status.abtcSats, status.maxWithdrawalSats) : 0;
  return (
    <form
      className="prime-fund-step"
      onSubmit={(e) => {
        e.preventDefault();
        void flow.review(() => funding.previewBtcWithdrawal(sats!, destination), { amount, to: destination });
      }}
    >
      <BridgeNotice error={statusError} onRetry={reload} blocked={blocked} />
      {!blocked && status?.lowLiquidity && (
        <div className="prime-bridge-notice" role="status">
          The bridge is low on BTC, so payouts may take longer than usual.
        </div>
      )}
      <AmountField
        value={amount}
        onChange={setAmount}
        available={status && status.abtcSats !== null ? `${formatSatsAsBtc(status.abtcSats)} aBTC` : null}
        onMax={max > 0 ? () => setAmount((max / 1e8).toFixed(8)) : undefined}
        disabled={flow.busy}
        hint={
          status
            ? `From ${formatSatsAsBtc(status.minWithdrawalSats)} to ${formatSatsAsBtc(status.maxWithdrawalSats)} BTC.`
            : statusError
              ? ""
              : "Checking the bridge…"
        }
      />
      <div className="form-field">
        <label className="form-field-label" htmlFor="prime-fund-destination">
          Bitcoin address
        </label>
        <div className="form-field-input">
          <input
            id="prime-fund-destination"
            autoComplete="off"
            spellCheck={false}
            placeholder="bc1…"
            value={destination}
            disabled={flow.busy}
            onChange={(e) => setDestination(e.target.value.trim())}
          />
        </div>
        {destination && !checked.ok && (
          <div className="form-field-hint">Enter a valid Bitcoin Mainnet address.</div>
        )}
      </div>
      {flow.error && <ErrorBanner message={flow.error} />}
      <button
        type="submit"
        className="btn btn-primary btn-full"
        disabled={!status || !!blocked || !sats || !checked.ok || flow.busy}
      >
        {flow.busy ? "Preparing…" : "Review withdrawal"}
      </button>
    </form>
  );
}
