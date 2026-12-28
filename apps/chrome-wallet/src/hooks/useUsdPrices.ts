import { useEffect, useState } from "react";
import { getBtcUsdPrice } from "../utils/btc-price";
import { getPrimeShareValues } from "../utils/prime-share-value";
import type { UsdPrices } from "../utils/token-usd";
import { useWallet } from "./useWallet";

export interface UsdPricesState extends UsdPrices {
  loading: boolean;
  /** When the BTC price was fetched, if it is old and couldn't be refreshed. */
  staleSince: number | null;
}

const NONE: UsdPricesState = { btcUsd: null, shares: {}, loading: false, staleSince: null };

/** Prices for everything the wallet can value. Testnet has none, so test coins never show dollars. */
export function useUsdPrices(): UsdPricesState {
  const { network } = useWallet().state;
  const [prices, setPrices] = useState<UsdPricesState>({ ...NONE, loading: true });

  useEffect(() => {
    if (network !== "mainnet") {
      setPrices(NONE);
      return;
    }
    let cancelled = false;
    setPrices({ ...NONE, loading: true });
    void (async () => {
      const [btc, shares] = await Promise.all([getBtcUsdPrice(), getPrimeShareValues()]);
      if (cancelled) return;
      setPrices({ btcUsd: btc.price, shares, loading: false, staleSince: null });
      if (!btc.refresh) return;
      const fresh = await btc.refresh;
      if (cancelled) return;
      setPrices((p) => (fresh === null ? { ...p, staleSince: btc.fetchedAt } : { ...p, btcUsd: fresh }));
    })();
    return () => {
      cancelled = true;
    };
  }, [network]);

  return prices;
}
