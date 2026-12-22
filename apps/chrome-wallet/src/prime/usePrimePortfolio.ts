import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "../hooks/useWallet";
import {
  PRIME_GET_PORTFOLIO_MESSAGE,
  type PrimePortfolioResponse,
  type PrimePortfolioSnapshot,
} from "./types";

export interface UsePrimePortfolioResult {
  snapshot: PrimePortfolioSnapshot | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
}

/**
 * UI hook for Arch Prime read-only portfolio state. Always fetches through the
 * background service worker so network requests, caching, and badge syncing
 * stay off the popup UI thread.
 */
export function usePrimePortfolio(): UsePrimePortfolioResult {
  const { activeAccount, state } = useWallet();
  const [snapshot, setSnapshot] = useState<PrimePortfolioSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const seqRef = useRef(0);

  const accountKey = `${state.network}:${activeAccount?.id ?? ""}:${activeAccount?.publicKeyHex ?? ""}:${activeAccount?.archAddress ?? ""}`;

  const load = useCallback(
    async (force = false) => {
      const seq = ++seqRef.current;
      if (force) setRefreshing(true);
      else setLoading(true);

      try {
        const res = (await chrome.runtime.sendMessage({
          type: PRIME_GET_PORTFOLIO_MESSAGE,
          force,
        })) as PrimePortfolioResponse | undefined;
        if (seq !== seqRef.current) return;
        if (res?.ok && res.data) {
          setSnapshot(res.data);
        } else {
          setSnapshot({
            status: "error",
            network: state.network,
            fetchedAt: Date.now(),
            account: null,
            bridgeHistory: [],
            pendingBridgeCount: 0,
            bridgeReadiness: null,
            health: "healthy",
            nearestLiqDistancePct: null,
            error: res?.error || "Could not load Arch Prime portfolio right now.",
          });
        }
      } catch {
        if (seq !== seqRef.current) return;
        setSnapshot({
          status: "error",
          network: state.network,
          fetchedAt: Date.now(),
          account: null,
          bridgeHistory: [],
          pendingBridgeCount: 0,
          bridgeReadiness: null,
          health: "healthy",
          nearestLiqDistancePct: null,
          error: "Could not load Arch Prime portfolio right now.",
        });
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [state.network],
  );

  useEffect(() => {
    setSnapshot(null);
    void load(false);
  }, [accountKey, load]);

  const refresh = useCallback(async () => {
    await load(true);
  }, [load]);

  return { snapshot, loading, refreshing, refresh };
}
