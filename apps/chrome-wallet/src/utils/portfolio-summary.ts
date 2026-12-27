/**
 * What the home screen's headline says about an account's holdings.
 * Distinguishes test assets, empty, unavailable, and partially valued
 * holdings, so an unknown balance or a missing price is never shown as
 * a zero, and test coins are never given a dollar value.
 */
import type { NetworkId } from "../state/types";
import type { PortfolioValuation } from "./prices";
import { formatAmountText, formatUsd } from "./format";
import { rawTokenAmountToInput } from "./send-amounts";

export interface HoldingsSnapshot {
  network: NetworkId;
  /** Confirmed + pending sats over readable addresses; null when none could be read. */
  btcSats: number | null;
  /** Some, but not all, of the account's Bitcoin addresses couldn't be read. */
  btcPartial: boolean;
  /** Null when the Arch account couldn't be read. */
  archLamports: number | null;
  /** Null while the token list isn't known (still loading, or failed). */
  tokenCount: number | null;
  /** The token list couldn't be read. */
  tokensUnavailable?: boolean;
}

export type PortfolioTone = "value" | "test" | "empty" | "unavailable";

export interface PortfolioHeadline {
  tone: PortfolioTone;
  primary: string;
  secondary: string;
  /** Short caveats shown under the headline, most important first. */
  notes: string[];
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function describePortfolio(
  snapshot: HoldingsSnapshot,
  /** Null while prices load. */
  valuation: PortfolioValuation | null,
  /** Age of the prices when they are old and couldn't be refreshed. */
  staleSince: number | null = null,
): PortfolioHeadline {
  const { btcSats, archLamports } = snapshot;
  if (btcSats === null && archLamports === null) {
    return {
      tone: "unavailable",
      primary: "Balances unavailable",
      secondary: "Couldn't reach the indexer",
      notes: [],
    };
  }

  const primary = archLamports === null ? "—" : `${formatAmountText(rawTokenAmountToInput(String(archLamports), 9), 9)} ARCH`;
  const notes: string[] = [];
  if (btcSats === null) notes.push("Bitcoin balance couldn't be loaded");
  else if (snapshot.btcPartial) notes.push("Some Bitcoin addresses couldn't be loaded");
  if (archLamports === null) notes.push("ARCH balance couldn't be loaded");
  if (snapshot.tokensUnavailable) notes.push("Token balances couldn't be loaded");

  // Unknown tokens are not "no tokens": a token-only wallet must not read as empty.
  const isEmpty = (btcSats ?? 0) === 0 && (archLamports ?? 0) === 0 && snapshot.tokenCount === 0;
  if (isEmpty && notes.length === 0) {
    return { tone: "empty", primary, secondary: "No assets yet", notes };
  }

  if (snapshot.network !== "mainnet") {
    return {
      tone: "test",
      primary,
      secondary: "Test assets · no monetary value",
      notes,
    };
  }

  if (!valuation) return { tone: "value", primary, secondary: "Getting prices…", notes };

  const { totalUsd, unpricedTokens } = valuation;
  if (((btcSats ?? 0) > 0 && !valuation.btcPriced) || (totalUsd === 0 && unpricedTokens > 0)) {
    return { tone: "value", primary, secondary: "USD price unavailable", notes };
  }

  // The headline is the ARCH balance. It has no price, so the dollars are
  // everything else the account holds.
  const holdsArch = (archLamports ?? 0) > 0;
  if (holdsArch && totalUsd === 0 && notes.length === 0 && snapshot.tokenCount === 0) {
    return { tone: "value", primary, secondary: "No other assets", notes };
  }
  // Anything that couldn't be read or priced makes the figure a part, not the whole.
  const partial = notes.length > 0 || unpricedTokens > 0;
  if (unpricedTokens > 0) notes.push(`Excludes ${plural(unpricedTokens, "token")} with no price`);
  if (staleSince !== null) notes.push(`Prices from ${timeOf(staleSince)}`);
  const usd = formatUsd(totalUsd);
  return {
    tone: "value",
    primary,
    secondary: holdsArch ? `+ ${usd} in other assets` : partial ? `Partial value · ${usd}` : `Portfolio value · ${usd}`,
    notes,
  };
}
