import { useState, useEffect, useMemo } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useWallet } from "../../hooks/useWallet";
import { useWideMode } from "../../hooks/useWideMode";
import { localArchAddress } from "../../utils/account-arch-address";
import { resolveAccountAddresses } from "../../state/account-addresses";
import { withStandardLocalKey } from "../../state/local-account-keys";
import { signerInfo } from "../../wallets/capabilities";
import { isAnsEnabledForNetwork, openAnsManager, resolvePrimaryName } from "../../utils/name-service";
import CopyButton from "../../components/CopyButton";
import ArchIcon from "../../components/ArchIcon";
import { AddressGapNotice } from "../../components/AddressGapNotice";
import { usePointerGlow } from "../../components/motion/usePointerGlow";
import { receiveDestinations, type ReceiveTab } from "./receive-destinations";

export default function Receive() {
  const { activeAccount: selectedAccount, state } = useWallet();
  // Never offer a seed wallet's previous address for new deposits, even
  // while the user is viewing it to move funds out.
  const activeAccount = selectedAccount && withStandardLocalKey(selectedAccount, state.network);
  const wide = useWideMode(720);
  const pointerGlow = usePointerGlow();
  const [tab, setTab] = useState<ReceiveTab>("arch");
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
      <div className="receive-header">
        <h2 className="receive-title">Receive</h2>
        <div className="receive-subtitle">Choose what you're receiving to get the right address.</div>
      </div>

      <div className="receive-segmented" role="tablist">
        {destinations.map((d) => (
          <button
            key={d.id}
            role="tab"
            aria-selected={current.id === d.id}
            className={`receive-segment ${current.id === d.id ? "active" : ""}`}
            onClick={() => setTab(d.id)}
          >
            <span className="receive-segment-icon" aria-hidden>
              {d.id === "arch" ? (
                <ArchIcon size={12} color={current.id === "arch" ? "currentColor" : "var(--text-muted)"} />
              ) : d.id === "ordinals" ? (
                "◈"
              ) : (
                "₿"
              )}
            </span>
            <span>{d.tabLabel}</span>
          </button>
        ))}
      </div>

      <div className="receive-card">
        <div className="receive-meta">
          <div className="receive-meta-label">{current.title}</div>
          <div className="receive-meta-network">{current.network}</div>
          {current.id === "arch" && primaryName && (
            <button
              type="button"
              className="receive-meta-network receive-meta-link"
              title={`View ${primaryName} on ANS`}
              onClick={() => void openAnsManager({ view: primaryName })}
            >
              {primaryName}
            </button>
          )}
          {current.id === "arch" && isAnsEnabledForNetwork(state.network) && !primaryName && (
            <button
              type="button"
              className="receive-meta-network receive-meta-link"
              onClick={() => void openAnsManager("register")}
            >
              Get a .arch name
            </button>
          )}
        </div>

        {address ? (
          <>
            <div className="receive-qr-frame" {...pointerGlow}>
              <QRCodeSVG
                value={address}
                size={wide ? 176 : 148}
                bgColor="#ffffff"
                fgColor="#0d0f17"
                level="M"
                marginSize={2}
              />
            </div>
            <code className="receive-address-text mono" title={address}>{address}</code>
            <CopyButton text={address} className="receive-copy-full" label="Copy address" />
            <div className="receive-accepts">
              Only send <strong>{current.accepts}</strong> on <strong>{current.network}</strong>.
            </div>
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

      {current.note && <div className="receive-hint">{current.note}</div>}
    </div>
  );
}
