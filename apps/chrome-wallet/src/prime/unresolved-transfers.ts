/**
 * Transfers that may have been sent, per account and kind, held in the
 * service worker so that leaving the page can't lose the warning.
 */
import { FundingError, type FundingPreview, type UnresolvedTransfer } from "./funding-types";

export function createUnresolvedTransfers() {
  const pending = new Map<string, UnresolvedTransfer & { accountId: string }>();
  const key = (accountId: string, kind: FundingPreview["kind"]) => `${accountId}:${kind}`;

  return {
    add(accountId: string, transfer: UnresolvedTransfer): void {
      pending.set(key(accountId, transfer.preview.kind), { ...transfer, accountId });
    },
    get(accountId: string, kind: FundingPreview["kind"]): UnresolvedTransfer | null {
      const found = pending.get(key(accountId, kind));
      return found ? { preview: found.preview, details: found.details } : null;
    },
    refuseWhilePending(accountId: string, kind: FundingPreview["kind"]): void {
      const found = pending.get(key(accountId, kind));
      if (found) throw new FundingError("outcome_unknown", found.details);
    },
    delete(accountId: string, kind: FundingPreview["kind"]): void {
      pending.delete(key(accountId, kind));
    },
    keepOnlyFor(activeAccountId: string | null): void {
      for (const [id, { accountId }] of pending) if (accountId !== activeAccountId) pending.delete(id);
    },
    clear(): void {
      pending.clear();
    },
  };
}
