/**
 * What the service worker answers when a site's request is checked against
 * the site's daily spend caps, and how that reads on screen. The rules are
 * in `state/spend-policy.ts`.
 */
import { ARCH_DECIMALS, BTC_DECIMALS, formatBaseUnits } from "./amount-display";

export type SpendAsset = "arch" | "btc";

/** A request whose cost the wallet can't express in ARCH or BTC. */
export type UnvaluedKind = "token" | "blind" | "psbt" | "arch-tx";

/** Amounts are decimal strings: extension messages can't carry a bigint. */
export type SpendRefusal =
  | {
      code: "CAP_EXCEEDED";
      asset: SpendAsset;
      capAmount: string;
      recentAmount: string;
      requestedAmount: string;
    }
  | { code: "PASSWORD_REQUIRED"; kind: UnvaluedKind }
  | { code: "RECENT_SPEND_UNKNOWN" }
  | { code: "INVALID_CAP" }
  | { code: "REQUEST_REFUSED"; reason: string };

export type SpendDecision = { ok: true } | ({ ok: false } & SpendRefusal);

const WHERE = "Settings → Connected Sites";

const UNVALUED: Record<UnvaluedKind, string> = {
  token: "The caps count ARCH and BTC, so they can't measure this token transfer.",
  blind: "The wallet can't read what this signature authorizes, so it can't count it against the cap.",
  "arch-tx": "The caps only count plain ARCH sends on Mainnet, so they can't measure this transaction.",
  psbt: "The wallet can't tell exactly how much this transaction spends, so it can't count it against the cap.",
};

function amountText(asset: SpendAsset, amount: string): string {
  return asset === "arch"
    ? `${formatBaseUnits(BigInt(amount), ARCH_DECIMALS)} ARCH`
    : `${formatBaseUnits(BigInt(amount), BTC_DECIMALS)} BTC`;
}

export function spendRefusalMessage(refusal: SpendRefusal): string {
  switch (refusal.code) {
    case "CAP_EXCEEDED": {
      const text = (amount: string) => amountText(refusal.asset, amount);
      return (
        `Over this site's daily ${refusal.asset === "arch" ? "ARCH" : "Bitcoin"} spend cap. ` +
        `This request is for ${text(refusal.requestedAmount)}; ${text(refusal.recentAmount)} of the ` +
        `${text(refusal.capAmount)} cap was approved in the last 24 hours. ` +
        `To approve it, raise or remove the cap in ${WHERE}.`
      );
    }
    case "PASSWORD_REQUIRED":
      return `This site has a daily spend cap. ${UNVALUED[refusal.kind]} Enter your wallet password to approve it anyway.`;
    case "RECENT_SPEND_UNKNOWN":
      return (
        "The record of recent spending was damaged, so this site's daily spend cap can't be checked. " +
        "Its spending is blocked for up to 24 hours. To approve sooner, remove the cap in " +
        `${WHERE}.`
      );
    case "INVALID_CAP":
      return `This site's daily spend cap can't be read. Set it again in ${WHERE}.`;
    case "REQUEST_REFUSED":
      return refusal.reason;
  }
}
