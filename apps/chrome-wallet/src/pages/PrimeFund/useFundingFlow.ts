import { useCallback, useEffect, useRef, useState } from "react";
import { useHoldNavigation } from "../../hooks/useNavigationHold";
import { funding } from "../../prime/funding-client";
import { fundingErrorText } from "../../prime/funding-copy";
import { FundingError, type FundingPreview, type FundingReceipt } from "../../prime/funding-types";
import { isExternalAccount, type WalletAccount } from "../../state/types";
import { reopenForExternalSigning } from "../../utils/runtime-context";
import { useSigningSession } from "./useSigningSession";

export type FlowStep<P extends FundingPreview> =
  | { name: "form" }
  | { name: "review"; preview: P }
  | { name: "sent"; preview: P; receipt: FundingReceipt }
  /** It may have been sent. There is no way back to a plain retry from here. */
  | { name: "unknown"; preview: P; details: Record<string, string> };

/**
 * Form, review, confirm, result: the steps every bridge transfer goes
 * through. `onReviewing` lets the page put away what would unmount this
 * flow, and lose its result, while the worker signs.
 */
export function useFundingFlow<P extends FundingPreview>(
  account: WalletAccount,
  tab: "deposit" | "withdraw",
  onReviewing: (reviewing: boolean) => void,
) {
  const [step, setStep] = useState<FlowStep<P>>({ name: "form" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const { gate, withSession } = useSigningSession(account);
  const kind: FundingPreview["kind"] = tab === "deposit" ? "btc-deposit" : "btc-withdrawal";

  const reviewing = step.name === "review";
  useEffect(() => {
    onReviewing(reviewing);
    return () => onReviewing(false);
  }, [reviewing, onReviewing]);

  // Busy on the review step means a confirmation is on its way. While an email
  // code is being asked for, nothing is, and the user may walk away.
  useHoldNavigation(reviewing && busy && !gate);

  /** The worker's record of an unclear send outlives this form. True if there was one. */
  const showUnresolved = useCallback(async () => {
    const record = await funding.unresolved(kind).catch(() => null);
    if (record) setStep({ name: "unknown", preview: record.preview as P, details: record.details });
    return !!record;
  }, [kind]);
  useEffect(() => {
    void showUnresolved();
  }, [showUnresolved]);

  const run = useCallback(async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(fundingErrorText(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  /** `fields` fill the form again if signing needs a window of its own. */
  const review = useCallback(
    (request: () => Promise<P>, fields: Record<string, string>) =>
      run(async () => {
        if (isExternalAccount(account)) {
          const query = new URLSearchParams({ tab, ...fields });
          if (await reopenForExternalSigning(`/prime/fund?${query}`)) return;
        }
        try {
          setStep({ name: "review", preview: await request() });
        } catch (err) {
          const unclear = err instanceof FundingError && err.code === "outcome_unknown";
          if (!unclear || !(await showUnresolved())) throw err;
        }
      }),
    [run, account, tab, showUnresolved],
  );

  const confirm = useCallback(
    (preview: P) =>
      run(async () => {
        try {
          const receipt = await withSession(() => funding.confirm(preview.id));
          setStep({ name: "sent", preview, receipt });
        } catch (err) {
          if (err instanceof FundingError && err.code === "outcome_unknown") {
            if (!(await showUnresolved())) setStep({ name: "unknown", preview, details: err.details ?? {} });
            return;
          }
          // The worker drops a preview it has tried, so this one is spent.
          setStep({ name: "form" });
          throw err;
        }
      }),
    [run, withSession, showUnresolved],
  );

  /** The user has checked what happened to an unclear send. */
  const acknowledge = useCallback(
    () =>
      run(async () => {
        await funding.acknowledge(kind);
        setStep({ name: "form" });
      }),
    [run, kind],
  );

  const back = useCallback(() => {
    setStep({ name: "form" });
    setError(null);
  }, []);

  return { step, busy, error, gate, review, confirm, back, acknowledge };
}
