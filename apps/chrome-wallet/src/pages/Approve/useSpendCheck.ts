import { useEffect, useState } from "react";
import type { AppState } from "../../state/types";
import { walletStore } from "../../state/wallet-store";
import type { SpendDecision } from "../../utils/spend-decision";

/**
 * Whether the service worker would let `requestId` through its site's daily
 * spend caps right now; null until it has answered. Only for display:
 * `authorizeRequest` decides. Checked again whenever the wallet state
 * changes, as a changed cap or another approved request does.
 */
export function useSpendCheck(requestId: string | null, state: AppState) {
  const [decision, setDecision] = useState<SpendDecision | null>(null);

  useEffect(() => setDecision(null), [requestId]);

  useEffect(() => {
    if (!requestId || state.locked) return;
    let cancelled = false;
    walletStore
      .checkRequestSpend(requestId)
      .catch((): SpendDecision => ({
        ok: false,
        code: "REQUEST_REFUSED",
        reason: "Couldn't check this site's daily spend cap. Close this window and try again.",
      }))
      .then((next) => {
        if (!cancelled) setDecision(next);
      });
    return () => {
      cancelled = true;
    };
  }, [requestId, state]);

  return [decision, setDecision] as const;
}
