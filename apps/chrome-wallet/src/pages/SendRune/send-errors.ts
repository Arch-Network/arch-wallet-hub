/**
 * What the rune and inscription send pages show when a step fails.
 *
 * The underlying errors name indexer paths, HTTP statuses, Turnkey
 * activity codes and account ids -- useful in a bug report, not on
 * screen. Each helper logs the original message (so "Copy details" on
 * the error banner still carries it), ties the shown text to the Hub
 * request id when there is one, and returns plain wording.
 *
 * Shared by SendRune and SendInscription; both build, sign and
 * broadcast the same way.
 */
import { isIndexerAuthError, isIndexerRateLimitError } from "../../utils/indexer";
import { HubIndexerError, rememberShownError } from "../../utils/hub-error";
import { log } from "../../utils/log";
import { AssetDataUnavailableError } from "../../utils/btc-utxos";
import { BridgeError } from "../../wallets/bridge/errors";

const BUSY = "The network is busy right now. Wait a moment and try again.";

function isDefinitiveBroadcastRejection(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  // If bitcoind says the tx is already known or in the chain, never tell
  // the user "nothing was sent".
  if (/already\s+(in\s+block\s*chain|known)/i.test(message)) return false;

  if (err instanceof HubIndexerError) {
    const effectiveStatus = err.upstreamStatus ?? err.status;
    return effectiveStatus === 400 || effectiveStatus === 422;
  }

  const status = (err as { status?: unknown; statusCode?: unknown })?.status ??
    (err as { statusCode?: unknown })?.statusCode;
  if (status === 400 || status === 422) return true;

  // Direct IndexerClient errors embed the HTTP status in `Indexer POST ... 400 Bad Request: ...`
  // or carry bitcoind RPC rejection codes (-25, -26, -27) / mempool policy phrases.
  if (/\b(?:400\s+Bad\s+Request|422\s+Unprocessable)\b/i.test(message)) return true;
  if (/"code"\s*:\s*-2[567]\b/.test(message)) return true;
  if (/(?:min relay fee|bad-txns|missing-inputs|non-mandatory-script-verify-flag|\bdust\b)/i.test(message)) {
    return true;
  }
  return false;
}

function shown(text: string, stage: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? "");
  log.warn(`Send ${stage} failed`, { message: message.slice(0, 300) });
  rememberShownError(text, err);
  return text;
}

/** A read the page needs before the form (balance, inscription) failed. */
export function describeLoadError(err: unknown, what: string): string {
  if (isIndexerAuthError(err)) return shown(`Unlock the wallet to load ${what}.`, "load", err);
  if (isIndexerRateLimitError(err)) return shown(BUSY, "load", err);
  return shown(`Couldn't load ${what}. Check your connection and try again.`, "load", err);
}

/**
 * Building the unsigned transaction failed for a reason the page has
 * no specific wording for (callers map the known error codes first).
 */
export function describePrepareError(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (code === "INVALID_ADDRESS" && err instanceof Error) return err.message;
  if (err instanceof AssetDataUnavailableError) return shown(err.message, "prepare", err);
  if (code === "NO_UTXOS") {
    return shown(
      "This address has no Bitcoin to pay the network fee. Send some BTC to it first.",
      "prepare",
      err,
    );
  }
  if (isIndexerRateLimitError(err)) return shown(BUSY, "prepare", err);
  return shown(
    "Couldn't prepare this transaction. Check your connection and try again.",
    "prepare",
    err,
  );
}

/** The signer refused or failed. Nothing was broadcast. */
export function describeSignError(err: unknown): string {
  // Linked-wallet adapters already word their errors for users
  // ("You declined the request in Xverse.", wrong network, ...).
  if (err instanceof BridgeError) return err.message;
  const name = (err as { name?: unknown })?.name;
  if (name === "SessionLockedError") {
    return shown(
      "Your signing session has ended. Lock and unlock the wallet, then try again.",
      "sign",
      err,
    );
  }
  if (name === "WatchOnlyAccountError") {
    return shown(
      "This is a watch-only wallet, so it can't sign. Switch to a signing account.",
      "sign",
      err,
    );
  }
  return shown("Signing failed, so nothing was sent. Try again.", "sign", err);
}

/**
 * Broadcasting the signed transaction threw (after broadcastOrReconcile
 * checked whether the txid was already indexed). Only claim "nothing was
 * sent" when the node explicitly rejected the transaction; for timeouts,
 * 5xx or network failures, warn that the outcome is uncertain.
 */
export function describeBroadcastError(err: unknown): string {
  if (isIndexerRateLimitError(err)) return shown(BUSY, "broadcast", err);
  if (isDefinitiveBroadcastRejection(err)) {
    return shown(
      "The Bitcoin network didn't accept this transaction, so nothing was sent. Go back, review it again and retry.",
      "broadcast",
      err,
    );
  }
  return shown(
    "Couldn't confirm whether this transaction was broadcast. Check your activity before trying again.",
    "broadcast",
    err,
  );
}
