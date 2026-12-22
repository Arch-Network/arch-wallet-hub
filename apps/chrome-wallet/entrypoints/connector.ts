/**
 * External-wallet bridge (src/wallets/bridge): reaches Xverse, UniSat,
 * Phantom and the Ethereum/Solana sign-in wallets from the Hub connector
 * page. It only reads their globals; it never defines or replaces them.
 *
 * The service worker runs this in the page's main world, only in the
 * connector window it opened. It carries the wallet SDKs, so nothing
 * here belongs in `injected.ts`, which runs on every page.
 */

import { handleBridgeRequest } from "../src/wallets/bridge/handle";
import { BRIDGE_CHANNEL } from "../src/wallets/bridge/protocol";

const externalInFlight = new Set<string>();

export default defineUnlistedScript({
  main() {
    const w = window as any;
    // The worker injects before every request; one listener per document.
    if (w.__ARCH_WALLET_EXTERNAL_BRIDGE_INSTALLED) return;
    w.__ARCH_WALLET_EXTERNAL_BRIDGE_INSTALLED = true;

    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      if (event.origin !== window.location.origin) return;
      if (event.data?.channel !== BRIDGE_CHANNEL) return;
      if (event.data?.direction !== "to-page") return;
      const id = event.data.id;
      if (!id || externalInFlight.has(id)) return;
      externalInFlight.add(id);
      void handleBridgeRequest(event.data.request).then((response) => {
        externalInFlight.delete(id);
        window.postMessage(
          { channel: BRIDGE_CHANNEL, direction: "to-content", id, response },
          window.location.origin,
        );
      });
    });
  },
});
