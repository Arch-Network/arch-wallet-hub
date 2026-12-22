import type { WalletAccount } from "../state/types";
import { localArchAddress } from "../utils/account-arch-address";
import { ARCH_DECIMALS, formatBaseUnits } from "../utils/amount-display";
import type { IndexerClient } from "../utils/indexer";
import { isEmptyResultError, loadFailureMessage } from "../utils/load-failure";
import { isTimeoutError, TimeoutError } from "../utils/timeout";

export interface ProviderBalance {
  /** Whole lamports as decimal digits. */
  lamports: string;
  /** The same amount in ARCH, without thousands separators. */
  arch: string;
}

/**
 * Answer to a dapp's `arch.getBalance()`. Throws when the balance can't be
 * read, so a site never mistakes a failed read for an empty account.
 */
export async function readProviderBalance(
  account: WalletAccount,
  getIndexer: () => Promise<Pick<IndexerClient, "getAccountSummary">>,
): Promise<ProviderBalance> {
  const archAddress = localArchAddress(account);
  if (!archAddress) throw new Error("This account has no Arch address");

  let lamports: unknown;
  try {
    lamports = (await (await getIndexer()).getAccountSummary(archAddress)).lamports_balance ?? 0;
  } catch (err) {
    // The indexer 404s an address it has never seen: nothing received yet.
    if (!isEmptyResultError(err)) {
      const message = loadFailureMessage(err, "the balance");
      throw isTimeoutError(err) ? new TimeoutError(message, { cause: err }) : new Error(message);
    }
    lamports = 0;
  }
  if (typeof lamports !== "number" || !Number.isInteger(lamports) || lamports < 0) {
    throw new Error("Couldn't read the balance");
  }
  const amount = BigInt(lamports);
  return {
    lamports: amount.toString(),
    arch: formatBaseUnits(amount, ARCH_DECIMALS).replace(/,/g, ""),
  };
}
