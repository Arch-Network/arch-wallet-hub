import type { RuntimeTransaction } from "@/lib/arch/types";
import {
  signAndSendTransaction,
  type StatusCallback,
  type TransactionSigner,
} from "@/lib/arch/transaction-runner";
import { TransactionPendingError } from "@/lib/arch/pending";
import { waitForConfirmation } from "@/lib/indexer/transactions";
import type { NetworkConfig } from "@/lib/network/config";
import { propAmmBaseUrl } from "@/lib/swap/quote-client";
import type { Quote } from "@/lib/swap/types";

/** How long to wait for the RFQ server to answer `/rfq/swap`. */
const RFQ_SUBMIT_TIMEOUT_MS = 30_000;

/**
 * Hand a user-signed RFQ transaction to the prop-amm server, which adds the
 * quote signer's signature and submits it. Resolves once it confirms.
 *
 * Only a 4xx is a definitive failure (the server turned the swap away).
 * A lost reply — network error, timeout, 5xx, unreadable body — may come
 * after the server already submitted, so it throws
 * `TransactionPendingError` (with no txid: the server's co-signature is
 * part of it). So does a confirmation that outlasts the poll budget.
 */
export async function submitRfqSwap(
  config: NetworkConfig,
  quoteId: string,
  tx: RuntimeTransaction,
): Promise<string> {
  const unanswered = (cause: unknown) =>
    new TransactionPendingError(
      null,
      "submit-unanswered",
      "The swap was sent but the swap server did not answer; it may still go through",
      { cause },
    );

  let res: Response;
  try {
    res = await fetch(`${propAmmBaseUrl(config)}/rfq/swap`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...tx, quote_id: quoteId }),
      signal: AbortSignal.timeout(RFQ_SUBMIT_TIMEOUT_MS),
    });
  } catch (err) {
    throw unanswered(err);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const message = `PropAMM swap failed: HTTP ${res.status}${body ? `: ${body.slice(0, 240)}` : ""}`;
    if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new Error(message);
    throw unanswered(new Error(message));
  }
  let txid: unknown;
  try {
    txid = ((await res.json()) as { transaction_hash?: unknown }).transaction_hash;
  } catch (err) {
    throw unanswered(err);
  }
  if (typeof txid !== "string" || txid.length === 0) {
    throw unanswered(new Error("PropAMM swap reply had no transaction_hash"));
  }
  await waitForConfirmation(txid);
  return txid;
}

/**
 * Sign and submit a quote from `getAggregatedQuote`. CLAMM transactions go
 * straight to the chain; PropAMM transactions go back through `/rfq/swap`.
 */
export async function executeSwapQuote(
  config: NetworkConfig,
  quote: Quote,
  signer: TransactionSigner,
  { label, onStatus }: { label: string; onStatus?: StatusCallback },
): Promise<string> {
  let submit: ((tx: RuntimeTransaction) => Promise<string>) | undefined;
  if (quote.source === "propamm") {
    const quoteId = quote.rfqQuoteId;
    if (!quoteId) throw new Error("PropAMM quote is missing its RFQ id");
    submit = (tx) => submitRfqSwap(config, quoteId, tx);
  }
  return signAndSendTransaction(quote.runtimeTx, signer, {
    label,
    onStatus,
    signaturePlacement: "prepend",
    submit,
  });
}
