/**
 * What an account's holdings are worth, for the Home headline. ARCH isn't
 * part of it: it has no market price, so only its balance is shown.
 */
import { tokenUsdValue, type UsdPrices, usdPerUnitForMint } from "./token-usd";
import type { NetworkId } from "../state/types";

export interface PortfolioInput {
  btcSats: number;
  tokens: { mint: string; rawAmount: string | number; decimals: number }[];
  /** Needed to resolve mints against the known-token registry, which
   *  is per-network. */
  network: NetworkId;
}

export interface PortfolioValuation {
  /** Sum of priced positions only; see `btcPriced` / `unpricedTokens` for gaps. */
  totalUsd: number;
  btcPriced: boolean;
  /** How many held tokens have no price, and are missing from the total. */
  unpricedTokens: number;
}

const SATS_PER_BTC = 100_000_000;

export function valuatePortfolio(input: PortfolioInput, prices: UsdPrices): PortfolioValuation {
  const { btcUsd } = prices;
  let totalUsd = btcUsd === null ? 0 : (input.btcSats / SATS_PER_BTC) * btcUsd;
  let unpricedTokens = 0;
  for (const { mint, rawAmount, decimals } of input.tokens) {
    const usd = tokenUsdValue(rawAmount, decimals, usdPerUnitForMint(mint, input.network, prices));
    if (usd === null) unpricedTokens++;
    else totalUsd += usd;
  }
  return { totalUsd, btcPriced: btcUsd !== null, unpricedTokens };
}
