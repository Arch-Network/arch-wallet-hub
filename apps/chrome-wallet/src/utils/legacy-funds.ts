import type { LegacyLocalKey } from "../state/types";
import { formatArch, formatBtc } from "./format";
import { summarySats } from "./btc-holdings";
import type { IndexerClient } from "./indexer";

type LegacyFundsIndexer = Pick<IndexerClient, "getBtcAddressSummary" | "getAccountSummary" | "getAccountTokens">;

/**
 * What a seed wallet's previous address still holds, as display text
 * ("0.00100000 BTC", "2 tokens"). Empty when it holds nothing or can't be
 * read; Settings offers the previous address either way.
 */
export async function describeLegacyFunds(indexer: LegacyFundsIndexer, key: LegacyLocalKey): Promise<string[]> {
  const [btc, arch, tokens] = await Promise.allSettled([
    indexer.getBtcAddressSummary(key.btcAddress),
    indexer.getAccountSummary(key.archAddress),
    indexer.getAccountTokens(key.archAddress),
  ]);
  const found: string[] = [];
  if (btc.status === "fulfilled") {
    const { confirmed, pending } = summarySats(btc.value);
    if (confirmed + pending > 0) found.push(formatBtc(confirmed + pending));
  }
  if (arch.status === "fulfilled") {
    const lamports = arch.value.lamports_balance ?? 0;
    if (lamports > 0) found.push(`${formatArch(lamports)} ARCH`);
  }
  if (tokens.status === "fulfilled") {
    const held = (tokens.value.tokens ?? []).filter((t) => Number(t.amount ?? 0) > 0).length;
    if (held > 0) found.push(held === 1 ? "1 token" : `${held} tokens`);
  }
  return found;
}
