/**
 * Events the wallet pushes to the pages of connected sites. The service
 * worker decides who gets what (messaging/provider-view.ts); this is the
 * page's end. Bundled into the page script, so types and a listener only.
 */

import type { NetworkId } from "../state/types";
import type { ProviderEventEmitter } from "./events";

/** The account fields a connected site sees, as `connect()` returns them. */
export interface ProviderAccount {
  address: string;
  publicKey: string;
  archAddress?: string;
  kind?: string;
}

export type ConnectResult = ProviderAccount & { network: NetworkId };

export type WalletEvent = "accountChanged" | "networkChanged" | "lock" | "unlock" | "disconnect";

/**
 * Re-emit the wallet's events on a provider. `accountChanged` goes to
 * `onAccount`, as each provider names and shapes it differently;
 * `disconnect` fires once per connection, whichever side ended it.
 */
export function relayWalletEvents(
  emitter: ProviderEventEmitter,
  onAccount: (account: ProviderAccount | null) => void,
) {
  let connected: boolean | undefined;
  const connection = {
    opened() {
      connected = true;
    },
    closed() {
      if (connected === false) return;
      connected = false;
      emitter.emit("disconnect");
    },
  };

  if (typeof window !== "undefined") {
    window.addEventListener?.("message", (e: MessageEvent) => {
      if (e.source !== window || e.origin !== window.location.origin) return;
      const { channel, direction, event, data } = e.data ?? {};
      if (channel !== "arch-wallet-provider" || direction !== "to-page" || typeof event !== "string") return;
      if (event === "disconnect") return connection.closed();
      if (event !== "accountChanged") return emitter.emit(event, data);
      if (data) connection.opened();
      onAccount(data);
    });
  }

  return connection;
}
