import { useCallback, useState } from "react";
import type { NetworkId } from "../state/types";
import { hasConfirmedMainnet, markMainnetConfirmed } from "../utils/mainnet-confirm";

export interface MainnetSwitchConfirm {
  /** The "Mainnet uses real funds" prompt should be on screen. */
  confirming: boolean;
  /** Switch to `next`, asking first if it's this install's first switch to mainnet. */
  request: (next: NetworkId, current: NetworkId) => Promise<void>;
  /** The user accepted the prompt: remember that, then switch. */
  confirm: () => Promise<void>;
  cancel: () => void;
}

/**
 * The first-time mainnet gate every network switch goes through (header
 * menu, Settings). One confirmation covers the whole install; see
 * `utils/mainnet-confirm`.
 */
export function useMainnetSwitchConfirm(
  apply: (network: NetworkId) => void | Promise<void>,
): MainnetSwitchConfirm {
  const [confirming, setConfirming] = useState(false);

  const request = useCallback(
    async (next: NetworkId, current: NetworkId) => {
      if (next === current) return;
      if (next === "mainnet" && !(await hasConfirmedMainnet())) {
        setConfirming(true);
        return;
      }
      setConfirming(false);
      await apply(next);
    },
    [apply],
  );

  const confirm = useCallback(async () => {
    setConfirming(false);
    await markMainnetConfirmed();
    await apply("mainnet");
  }, [apply]);

  const cancel = useCallback(() => setConfirming(false), []);

  return { confirming, request, confirm, cancel };
}
