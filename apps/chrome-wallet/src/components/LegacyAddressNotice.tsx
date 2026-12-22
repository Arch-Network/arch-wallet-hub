import { useEffect, useState } from "react";
import type { NetworkId, WalletAccount } from "../state/types";
import { isViewingLegacyKey, legacyLocalKeyOn } from "../state/local-account-keys";
import { walletStore } from "../state/wallet-store";
import { getIndexer } from "../utils/indexer";
import { describeLegacyFunds } from "../utils/legacy-funds";
import CopyButton from "./CopyButton";

export const NETWORK_NAME: Record<NetworkId, string> = { mainnet: "Mainnet", testnet4: "Testnet4" };

function CurrentAddress({ label, address }: { label: string; address: string }) {
  return (
    <div style={{ width: "100%" }}>
      <div className="input-label">{label}</div>
      <div className="address-chip address-chip-wrap">
        <span className="mono address-chip-value">{address}</span>
        <CopyButton text={address} />
      </div>
    </div>
  );
}

/**
 * Seed wallets only. Says when money is waiting at the address older
 * builds showed on this network, and, while the user is viewing that
 * address, where to move it. Renders nothing otherwise.
 */
export function LegacyAddressNotice({ account, network }: { account: WalletAccount; network: NetworkId }) {
  const legacy = legacyLocalKeyOn(account, network);
  const viewing = isViewingLegacyKey(account, network);
  const legacyAddress = legacy?.btcAddress;
  const [funds, setFunds] = useState<{ address: string; found: string[] } | null>(null);

  useEffect(() => {
    if (!legacy || viewing) return;
    let cancelled = false;
    getIndexer()
      .then((indexer) => describeLegacyFunds(indexer, legacy))
      .then((found) => {
        if (!cancelled) setFunds({ address: legacy.btcAddress, found });
      })
      .catch(() => {
        // Nothing claimed about funds we couldn't check.
      });
    return () => {
      cancelled = true;
    };
  }, [legacyAddress, viewing]);

  if (viewing && account.localKeys) {
    const current = account.localKeys[network];
    return (
      <div className="warning-banner gap-notice" role="status">
        <div>
          You're viewing this wallet's previous {NETWORK_NAME[network]} address. Send everything here to your current
          address, then switch back.
        </div>
        <CurrentAddress label="Current Bitcoin address" address={current.btcAddress} />
        <CurrentAddress label="Current Arch address" address={current.archAddress} />
        <button className="gap-notice-action" onClick={() => void walletStore.setViewLegacyLocalKey(account.id, false)}>
          Back to current address
        </button>
      </div>
    );
  }

  if (!legacy || funds?.address !== legacyAddress || !funds?.found.length) return null;
  return (
    <div className="warning-banner gap-notice" role="status">
      <div>
        Your previous {NETWORK_NAME[network]} address holds {funds.found.join(", ")}. Earlier versions showed a
        different {NETWORK_NAME[network]} address for this wallet. You can still spend what was sent there.
      </div>
      <button className="gap-notice-action" onClick={() => void walletStore.setViewLegacyLocalKey(account.id, true)}>
        View previous address
      </button>
    </div>
  );
}
