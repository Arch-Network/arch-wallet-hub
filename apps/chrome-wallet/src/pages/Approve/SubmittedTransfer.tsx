/**
 * Shown after a dApp transfer was sent but not confirmed yet. The dApp
 * already has its answer; this window stays open and follows the Hub
 * (whose GET reconciles the request against the chain) so the user sees
 * how it ends instead of an error that invites approving it again.
 */
import { useEffect, useState } from "react";
import type { NetworkId } from "../../state/types";
import { getClient } from "../../utils/sdk";
import { formatArchId } from "../../utils/format";
import { buildExplorerUrl, notifyTxFailed } from "../../utils/notifications";
import { closeThisExtensionWindow } from "../../utils/wallet-autoclose";
import { pollSigningRequestOutcome, type HubSubmitOutcome } from "../../utils/hub-submit-outcome";

type Props = {
  initial: HubSubmitOutcome;
  network: NetworkId;
  /** "ARCH transfer" / "Token transfer", for the failure notification. */
  label: string;
};

export default function SubmittedTransfer({ initial, network, label }: Props) {
  const [outcome, setOutcome] = useState(initial);
  const [pollDone, setPollDone] = useState(false);

  useEffect(() => {
    if (initial.kind !== "pending") return;
    const controller = new AbortController();
    (async () => {
      const client = await getClient();
      const next = await pollSigningRequestOutcome(client, initial, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setOutcome(next);
      setPollDone(true);
      if (next.kind === "succeeded") {
        setTimeout(() => void closeThisExtensionWindow(), 1_500);
      } else if (next.kind === "failed") {
        void notifyTxFailed({ title: `${label} failed`, message: next.message.slice(0, 200) });
      }
    })().catch(() => {
      if (!controller.signal.aborted) setPollDone(true);
    });
    return () => controller.abort();
  }, [initial, label]);

  const copy =
    outcome.kind === "succeeded"
      ? { badge: "✓", title: "Confirmed", detail: "The transfer confirmed on the Arch network." }
      : outcome.kind === "failed"
        ? { badge: "✕", title: "Transaction failed", detail: outcome.message }
        : pollDone
          ? {
              badge: "…",
              title: "Not confirmed yet",
              detail: "It may still go through. Check the explorer or Activity before trying again.",
            }
          : {
              badge: "…",
              title: "Submitted — confirming",
              detail: outcome.txid
                ? "Waiting for the Arch network to confirm. Don't approve it again."
                : "Wallet Hub didn't answer, so it may have been sent. Checking — don't approve it again.",
            };

  return (
    <div className="approve-page">
      <div className="send-success" role="status" style={{ flex: 1, justifyContent: "center" }}>
        <div
          className={`send-success-badge${outcome.kind === "pending" ? " send-success-badge--pending" : outcome.kind === "failed" ? " send-success-badge--failed" : ""}`}
          aria-hidden
        >
          {copy.badge}
        </div>
        <h2 className="send-success-title">{copy.title}</h2>
        <div className="send-success-subtitle">{copy.detail}</div>
        {outcome.txid && (
          <>
            <div className="send-success-txid">{formatArchId(outcome.txid)}</div>
            <a
              href={buildExplorerUrl({ kind: "arch", txid: outcome.txid, network })}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm btn-secondary"
            >
              View on Explorer →
            </a>
          </>
        )}
      </div>
      <button type="button" className="btn btn-secondary btn-full" onClick={() => void closeThisExtensionWindow()}>
        Close
      </button>
    </div>
  );
}
