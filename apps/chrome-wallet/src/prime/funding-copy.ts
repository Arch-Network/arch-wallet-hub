import { formatPrimeSats } from "./format";
import { FundingError, type FundingErrorCode } from "./funding-types";

const COPY: Record<Exclude<FundingErrorCode, "amount_outside_limits" | "insufficient_balance">, string> = {
  locked: "The wallet locked before anything was sent. Unlock it and review again.",
  mainnet_only: "Arch Prime is only on Mainnet.",
  watch_only: "This wallet is watch-only and can't sign.",
  no_mainnet_address: "This account has no Mainnet Taproot address, which the Arch Prime bridge needs.",
  invalid_amount: "Enter a valid amount.",
  invalid_destination: "Enter a valid Bitcoin Mainnet address.",
  region_restricted: "The Arch Prime bridge isn't available in your region.",
  deposits_paused: "Deposits are paused on the Arch Prime bridge right now.",
  withdrawals_paused: "Withdrawals are paused on the Arch Prime bridge right now.",
  service_hold: "The Arch Prime bridge is on hold right now. Try again later.",
  unavailable: "Arch Prime didn't answer. Try again in a moment.",
  rejected: "The request was refused, so nothing was sent. Review it and try again.",
  unverified_response: "The bridge's answer didn't match your request, so the wallet refused to sign it.",
  insufficient_btc: "Not enough confirmed BTC for this amount and its network fee.",
  protected_btc: "The rest of your BTC holds inscriptions or runes, so the wallet won't spend it.",
  preview_expired: "This review is out of date. Review the amounts again.",
  in_progress: "Another funding request is being signed. Finish that one first.",
  session_needed: "Your signing session has ended. Try again to open a new one.",
  signing_failed: "It wasn't signed, so nothing was sent.",
  signin_required: "Sign in to the bridge again to see this.",
  outcome_unknown: "The wallet couldn't confirm whether this was sent.",
};

/** What to tell the user about a failed funding request. */
export function fundingErrorText(err: unknown): string {
  // Anything else was thrown while opening a signing session, before sending.
  if (!(err instanceof FundingError)) return COPY.signing_failed;
  const { code, details = {} } = err;
  const btc = (key: string) => formatPrimeSats(Number(details[key]));
  if (code === "amount_outside_limits") {
    if (details.minimum_exclusive_sats) return `Enter more than ${btc("minimum_exclusive_sats")}.`;
    if (details.minimum_sats && details.maximum_sats) {
      return `Enter an amount from ${btc("minimum_sats")} to ${btc("maximum_sats")}.`;
    }
    return "This amount is outside the bridge's limits.";
  }
  if (code === "insufficient_balance") {
    return details.available_units
      ? `Your Main account holds ${formatPrimeSats(Number(details.available_units)).replace("BTC", "aBTC")}.`
      : "Your Main account doesn't hold enough for this.";
  }
  return COPY[code];
}
