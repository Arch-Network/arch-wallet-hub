import { useEffect, useRef, useState } from "react";
import { useMainnetSwitchConfirm } from "../hooks/useMainnetSwitchConfirm";
import { useNavigationHeld } from "../hooks/useNavigationHold";
import { resolvePrimaryName } from "../utils/name-service";
import AccountSwitcher from "./AccountSwitcher";
import ArchIcon from "./ArchIcon";
import MainnetSwitchConfirm from "./MainnetSwitchConfirm";
import type { WalletAccount, NetworkId } from "../state/types";
import type { NetworkStatus } from "../hooks/useApiStatus";

interface HeaderProps {
  account: WalletAccount | null;
  accounts: WalletAccount[];
  network: NetworkId;
  networkStatus: NetworkStatus;
  onLock: () => void;
  onNetworkChange?: (network: NetworkId) => void | Promise<void>;
  onSelectAccount: (accountId: string) => void | Promise<void>;
}

function LockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="10" width="14" height="10" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function dotClass(ns: NetworkStatus): string {
  if (ns.bitcoin === "checking" || ns.arch === "checking") return "network-dot-checking";
  if (ns.bitcoin === "disconnected" && ns.arch === "disconnected") return "network-dot-disconnected";
  if (ns.bitcoin === "disconnected" || ns.arch === "disconnected") return "network-dot-degraded";
  return "";
}

function pillClass(ns: NetworkStatus): string {
  if (ns.bitcoin === "disconnected" && ns.arch === "disconnected") return "network-pill-disconnected";
  if (ns.bitcoin === "disconnected" || ns.arch === "disconnected") return "network-pill-degraded";
  return "";
}

const NETWORK_OPTIONS: { id: NetworkId; label: string; sublabel: string }[] = [
  { id: "testnet4", label: "Testnet", sublabel: "Arch Testnet + Bitcoin Testnet4" },
  { id: "mainnet", label: "Mainnet", sublabel: "Arch Mainnet + Bitcoin Mainnet" },
];

interface NetworkSwitcherProps {
  network: NetworkId;
  networkStatus: NetworkStatus;
  onChange: (n: NetworkId) => void | Promise<void>;
}

function NetworkSwitcher({ network, networkStatus, onChange }: NetworkSwitcherProps) {
  const [open, setOpen] = useState(false);
  // Switching network would take the page, and its receipt, away too.
  const held = useNavigationHeld();
  const mainnetGate = useMainnetSwitchConfirm(onChange);
  const confirmingMainnet = mainnetGate.confirming;
  const cancelMainnet = mainnetGate.cancel;
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open && !confirmingMainnet) return;
    const handlePointer = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
        cancelMainnet();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        cancelMainnet();
      }
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, confirmingMainnet, cancelMainnet]);

  const handleSelect = async (next: NetworkId) => {
    setOpen(false);
    await mainnetGate.request(next, network);
  };

  return (
    <div className="network-switcher" ref={containerRef}>
      <button
        type="button"
        className={`network-pill network-pill-button ${pillClass(networkStatus)}`}
        onClick={() => setOpen((v) => !v)}
        disabled={held}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Switch network"
      >
        <span className={`network-dot ${dotClass(networkStatus)}`} />
        <span className="network-pill-label">
          {network === "testnet4" ? "Testnet" : "Mainnet"}
        </span>
        <span className="network-pill-caret"><ChevronDownIcon /></span>
      </button>

      {open && (
        <div className="network-menu" role="listbox" aria-label="Network">
          <div className="network-menu-header">Choose network</div>
          {NETWORK_OPTIONS.map((opt) => {
            const active = opt.id === network;
            return (
              <button
                key={opt.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`network-menu-item${active ? " active" : ""}`}
                onClick={() => handleSelect(opt.id)}
              >
                <span className={`network-menu-dot ${opt.id === "testnet4" ? "testnet" : "mainnet"}`} />
                <span className="network-menu-text">
                  <span className="network-menu-label">{opt.label}</span>
                  <span className="network-menu-sub">{opt.sublabel}</span>
                </span>
                {active && <span className="network-menu-check" aria-hidden><CheckIcon /></span>}
              </button>
            );
          })}
        </div>
      )}

      {confirmingMainnet && (
        <MainnetSwitchConfirm
          variant="popover"
          onConfirm={() => void mainnetGate.confirm()}
          onCancel={cancelMainnet}
        />
      )}
    </div>
  );
}

export default function Header({
  account,
  accounts,
  network,
  networkStatus,
  onLock,
  onNetworkChange,
  onSelectAccount,
}: HeaderProps) {
  const [primaryName, setPrimaryName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPrimaryName(null);
    if (!account?.archAddress) return;
    void resolvePrimaryName(account.archAddress, { network }).then((name) => {
      if (!cancelled) setPrimaryName(name);
    });
    return () => {
      cancelled = true;
    };
  }, [account?.archAddress, network]);

  return (
    <header className="app-header">
      <div className="header-inner">
        {account ? (
          <AccountSwitcher
            account={account}
            accounts={accounts}
            network={network}
            primaryName={primaryName}
            onSelect={onSelectAccount}
          />
        ) : (
          <div className="header-brand">
            <span className="header-brand-mark">
              <ArchIcon size={20} color="var(--color-brand)" />
            </span>
            <span className="header-wordmark">Arch Prime</span>
          </div>
        )}

        <div className="header-controls">
          {onNetworkChange ? (
            <NetworkSwitcher network={network} networkStatus={networkStatus} onChange={onNetworkChange} />
          ) : (
            <span className={`network-pill ${pillClass(networkStatus)}`}>
              <span className={`network-dot ${dotClass(networkStatus)}`} />
              {network === "testnet4" ? "Testnet" : "Mainnet"}
            </span>
          )}

          <button className="header-lock-btn" onClick={onLock} title="Lock wallet" aria-label="Lock wallet">
            <LockIcon />
          </button>
        </div>
      </div>
    </header>
  );
}
