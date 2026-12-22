import { useEffect, useState } from "react";
import TransferSummary from "../../components/Approve/TransferSummary";
import ErrorBanner from "../../components/ErrorBanner";
import { formatPrimeSats } from "../../prime/format";
import { funding } from "../../prime/funding-client";
import type { BtcDepositPreview } from "../../prime/funding-types";
import { identityAddress } from "../../state/account-addresses";
import type { WalletAccount } from "../../state/types";
import { formatSatsAsBtc } from "../../utils/amount-display";
import { getIndexer } from "../../utils/indexer";
import { tryParseBtcAmountToSats } from "../../utils/send-amounts";
import { btcBalanceFromSummary } from "../Send/useSendBalances";
import AmountField from "./AmountField";
import BridgeNotice from "./BridgeNotice";
import type { FormProps } from "./PrimeFund";
import ResultStep from "./ResultStep";
import ReviewStep from "./ReviewStep";
import SummaryRow from "./SummaryRow";
import { useBridgeStatus } from "./useBridgeStatus";
import { useFundingFlow } from "./useFundingFlow";

/** Confirmed BTC the wallet would spend, or null while it isn't known. */
function useSpendableSats(account: WalletAccount): number | null {
  const [sats, setSats] = useState<number | null>(null);
  const address = identityAddress(account, "mainnet");
  useEffect(() => {
    let current = true;
    if (!address) return;
    getIndexer()
      .then((indexer) => indexer.getBtcAddressSummary(address))
      .then((summary) => {
        const { confirmed, protectedSats } = btcBalanceFromSummary(summary);
        if (current) setSats(Math.max(0, confirmed - protectedSats));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [address]);
  return sats;
}

export default function BtcDeposit({ account, initial, onReviewing }: FormProps) {
  const { status, error: statusError, reload } = useBridgeStatus(funding.btcStatus);
  const flow = useFundingFlow<BtcDepositPreview>(account, "deposit", onReviewing);
  const spendable = useSpendableSats(account);
  const [amount, setAmount] = useState(initial.amount);
  const { step } = flow;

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
          title="Deposit to Arch Prime"
          amountLabel="You send"
          amount={formatSatsAsBtc(preview.amountSats)}
          symbol="BTC"
          recipients={[
            { label: "From your Bitcoin address", address: preview.fromAddress },
            {
              label: "To your Prime deposit vault",
              address: preview.depositAddress,
              detail: <div className="transfer-note">Checked against your account on Arch.</div>,
            },
          ]}
          fee={{
            value: formatPrimeSats(preview.networkFeeSats),
            note: `${preview.feeRate} sat/vB, paid on top of the amount.`,
          }}
        >
          <SummaryRow label="Bridge fee" value={formatPrimeSats(preview.bridgeFeeSats)} />
          <SummaryRow label="Main account receives" value={`${formatSatsAsBtc(preview.receiveSats)} aBTC`} />
        </TransferSummary>
      </ReviewStep>
    );
  }

  if (step.name === "sent" && step.receipt.kind === "btc-deposit") {
    return (
      <ResultStep tone="sent" title="Deposit sent" txid={step.receipt.txid}>
        <p>
          After 3 Bitcoin confirmations, {formatSatsAsBtc(step.preview.receiveSats)} aBTC arrives in your Main account.
          It shows up in bridge activity once the bridge sees it.
        </p>
      </ResultStep>
    );
  }

  if (step.name === "unknown") {
    return (
      <ResultStep
        tone="unknown"
        title="This deposit may have been sent"
        txid={step.details.txid}
        onDismiss={() => void flow.acknowledge()}
      >
        <p>
          The wallet didn't get a clear answer from the Bitcoin network. Check the transaction and your balance before
          you deposit again, or you may send it twice.
        </p>
      </ResultStep>
    );
  }

  const sats = tryParseBtcAmountToSats(amount);
  const blocked = status?.depositBlock;
  return (
    <form
      className="prime-fund-step"
      onSubmit={(e) => {
        e.preventDefault();
        void flow.review(() => funding.previewBtcDeposit(sats!), { amount });
      }}
    >
      <BridgeNotice error={statusError} onRetry={reload} blocked={blocked} />
      <AmountField
        value={amount}
        onChange={setAmount}
        available={spendable === null ? null : `${formatSatsAsBtc(spendable)} BTC`}
        disabled={flow.busy}
        hint={
          status
            ? `From ${formatSatsAsBtc(status.minDepositSats)} to ${formatSatsAsBtc(status.maxDepositSats)} BTC. Bridge fee ${formatSatsAsBtc(status.depositFeeSats)} BTC.`
            : statusError
              ? ""
              : "Checking the bridge…"
        }
      />
      <p className="prime-fund-note">Your BTC becomes aBTC in your Prime Main account after 3 confirmations.</p>
      {flow.error && <ErrorBanner message={flow.error} />}
      <button type="submit" className="btn btn-primary btn-full" disabled={!status || !!blocked || !sats || flow.busy}>
        {flow.busy ? "Preparing…" : "Review deposit"}
      </button>
    </form>
  );
}
