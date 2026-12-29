import { useNavigate, useLocation } from "react-router-dom";
import { useNavigationHeld } from "../hooks/useNavigationHold";
import ArchIcon from "./ArchIcon";
import { SIDE_NAV_ITEMS } from "./nav-items";
import type { NetworkId } from "../state/types";
import { APP_VERSION } from "../utils/version";

const NETWORK_LABELS: Record<NetworkId, string> = {
  testnet4: "Testnet",
  mainnet: "Mainnet",
};

interface SideNavProps {
  network: NetworkId;
}

export default function SideNav({ network }: SideNavProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const held = useNavigationHeld();

  return (
    <aside className="app-sidebar" aria-label="Primary navigation">
      <div className="side-nav-brand">
        <span className="side-nav-brand-mark">
          <ArchIcon size={26} color="var(--color-brand)" />
        </span>
        <div className="side-nav-brand-text">
          <span className="side-nav-brand-name">Arch Prime</span>
          <span className="side-nav-brand-network">{NETWORK_LABELS[network]}</span>
        </div>
      </div>

      {SIDE_NAV_ITEMS.map((item) => {
        const isActive = location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
        return (
          <button
            key={item.path}
            aria-current={isActive ? "page" : undefined}
            className={`side-nav-item ${isActive ? "active" : ""}`}
            onClick={() => navigate(item.path)}
            disabled={held}
          >
            <span className="side-nav-icon">
              <item.Icon active={isActive} />
            </span>
            {item.label}
          </button>
        );
      })}

      <div className="side-nav-spacer" />
      <div className="side-nav-footer">v{APP_VERSION}</div>
    </aside>
  );
}
