import { useState, useEffect, useMemo } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { localArchAddress } from "../../utils/account-arch-address";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { withStandardLocalKey } from "../../state/local-account-keys";
import { signerInfo } from "../../wallets/capabilities";
import { isAnsEnabledForNetwork, openAnsManager, resolvePrimaryName } from "../../utils/name-service";
import CopyButton from "../../components/CopyButton";
import BackBar from "../../components/BackBar";
import { AddressText } from "../../components/Approve/TransferSummary";
import { AssetIcon } from "../../components/TokenIcon";
import { AddressGapNotice } from "../../components/AddressGapNotice";
import AccountAvatar from "../../components/AccountAvatar";
import AssetTabs from "../../components/AssetTabs";
import { receiveDestinations, type ReceiveTab } from "./receive-destinations";

export default function Receive() {
  const { activeAccount: selectedAccount, state } = useWallet();
  // Never offer a seed wallet's previous address for new deposits, even
  // while the user is viewing it to move funds out.
  const activeAccount = selectedAccount && withStandardLocalKey(selectedAccount, state.network);
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [tab, setTab] = useState<ReceiveTab>(() => (["btc", "ordinals"] as const).find((id) => id === query.get("asset")) ?? "arch");
  const [resolvedName, setResolvedName] = useState<{ key: string; name: string | null } | null>(null);

  // Worked out on this device from the active account alone, so it can
  // never lag behind an account or network switch. No indexer lookup:
  // a receive address must not come from a response that may belong to
  // the previously selected account.
  const archAddress = activeAccount ? localArchAddress(activeAccount) : "";

  const destinations = useMemo(
    () =>
      activeAccount
        ? receiveDestinations(
            resolveAccountAddresses(activeAccount, state.network),
            archAddress,
            state.network,
            signerInfo(activeAccount).label,
          )
        : [],
    [selectedAccount, state.network, archAddress]
  );

  // Keyed by address + network so a name resolved for the previous
  // account is never shown beside the new account's address.
  const nameKey = `${state.network}:${archAddress}`;
  const primaryName = resolvedName?.key === nameKey ? resolvedName.name : null;
  useEffect(() => {
    if (!archAddress) return;
    let cancelled = false;
    resolvePrimaryName(archAddress, { network: state.network })
      .then((name) => {
        if (!cancelled) setResolvedName({ key: nameKey, name });
      })
      .catch(() => {
        // No name shown; the address itself is unaffected.
      });
    return () => {
      cancelled = true;
    };
  }, [archAddress, state.network, nameKey]);

  if (!activeAccount) return null;

  const current = destinations.find((d) => d.id === tab) ?? destinations[0];
  if (!current) return null;
  const { address } = current;

  return (
    <div className="receive-page">
      <BackBar title="Receive" onBack={() => navigate("/dashboard")} />

      <AssetTabs
        segmented
        label="Receive asset"
        panelId="receive-destination"
        value={current.id}
        onSelect={setTab}
        options={destinations.map((d) => ({
          id: d.id,
          label: (
            <>
              <AssetIcon asset={d.id === "arch" ? "arch" : "btc"} className="asset-icon is-sm" />
              <span>{d.tabLabel}</span>
            </>
          ),
        }))}
      />

      <div className="receive-card" id="receive-destination" role="tabpanel" aria-labelledby={`receive-destination-${current.id}`}>
        {address ? (
          <>
            <div className="receive-ticket">
              <div className="receive-owner">
                <AccountAvatar id={activeAccount.id} label={activeAccount.label} />
                <span title={activeAccount.label}>{activeAccount.label}</span>
              </div>
              <div className="receive-qr-frame">
                <QRCodeSVG
                  value={address}
                  title={`Scan to receive on ${current.network}`}
                  size={184}
                  bgColor="#ffffff"
                  fgColor="#0d0f17"
                  level="M"
                  marginSize={4}
                />
              </div>
              <div className="receive-label">{current.title}</div>
              <div className="receive-address-text" title={address}><AddressText address={address} /></div>
            </div>
            <div className="receive-accepts">
              Only send <strong>{current.accepts}</strong> on <strong>{current.network}</strong>.
            </div>
            {current.note && <div className="receive-hint">{current.note}</div>}
            <CopyButton key={address} text={address} className="receive-copy-full" label="Copy address" />
            {current.id === "arch" && primaryName && (
              <button
                type="button"
                className="link-btn"
                title={`View ${primaryName} on ANS`}
                onClick={() => void openAnsManager({ view: primaryName })}
              >
                {primaryName}
              </button>
            )}
            {current.id === "arch" && isAnsEnabledForNetwork(state.network) && !primaryName && (
              <button type="button" className="link-btn" onClick={() => void openAnsManager("register")}>
                Get a .arch name
              </button>
            )}
          </>
        ) : current.id === "arch" ? (
          <div className="receive-empty">This account has no Arch address.</div>
        ) : resolveAccountAddresses(activeAccount, state.network).gap ? (
          <div className="receive-missing">
            <AddressGapNotice account={activeAccount} network={state.network} />
          </div>
        ) : (
          <div className="receive-empty">This account has no verified address for this on {current.network}.</div>
        )}
      </div>
    </div>
  );
}
