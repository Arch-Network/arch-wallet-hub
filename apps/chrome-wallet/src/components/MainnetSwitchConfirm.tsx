import type { CSSProperties } from "react";

interface Props {
  onConfirm: () => void;
  onCancel: () => void;
  /** "popover" floats under the header's network pill; "inline" sits in a Settings card. */
  variant: "popover" | "inline";
  style?: CSSProperties;
}

/** The first-time "Switch to Mainnet?" prompt, paired with `useMainnetSwitchConfirm`. */
export default function MainnetSwitchConfirm({ onConfirm, onCancel, variant, style }: Props) {
  const popover = variant === "popover";
  return (
    <div
      className={popover ? "network-menu" : undefined}
      role="alertdialog"
      aria-label="Switch to Mainnet?"
      style={style}
    >
      <div
        className={popover ? "network-menu-header" : undefined}
        style={{
          color: "var(--color-negative-text)",
          ...(popover ? {} : { fontWeight: 600, fontSize: 13 }),
        }}
      >
        Switch to Mainnet?
      </div>
      <div
        style={{
          padding: popover ? "8px 12px" : "6px 0",
          fontSize: 12,
          color: "var(--text-secondary)",
        }}
      >
        Mainnet uses real funds. Make sure the Hub URL is HTTPS and that you intend to use real Bitcoin and ARCH.
      </div>
      <div style={{ display: "flex", gap: 8, padding: popover ? "8px 12px 12px" : "4px 0 0" }}>
        <button type="button" className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-sm btn-primary" style={{ flex: 1 }} onClick={onConfirm}>
          Switch
        </button>
      </div>
    </div>
  );
}
