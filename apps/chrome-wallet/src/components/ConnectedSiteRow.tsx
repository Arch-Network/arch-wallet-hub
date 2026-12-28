/**
 * One row of the Settings → Connected Sites list. Collapsed by
 * default; expanding reveals the Permission Center for that origin:
 *
 *   - Five capability toggles mirroring the SitePermissions struct:
 *     read state, sign message, sign Arch hash, send transfer,
 *     sign PSBT.
 *   - Daily spend caps in ARCH (stored as lamports) and BTC (stored as sats). Empty
 *     input means "no cap". A typed cap of 0 is honored as a kill
 *     switch. The service worker enforces them (spend-policy.ts).
 *   - Disconnect button -- final escape hatch when the user wants
 *     to forget the site entirely.
 *
 * Persistence happens via `walletStore.setSitePermissions` (partial
 * merges), `walletStore.setSiteSpendingCaps` (needs the password) and
 * `walletStore.disconnectSite`. The parent re-reads
 * `state.connectedSites` from the wallet hook on every render, so we
 * just call the mutator and the row re-renders naturally.
 */

import { useState } from "react";
import type { ConnectedSite, SiteCapabilities, SitePermissions, SiteSpendingCaps } from "../state/types";
import { DEFAULT_SITE_PERMISSIONS } from "../state/types";
import { walletStore } from "../state/wallet-store";
import SpendCapField from "./SpendCapField";
import { ARCH_DECIMALS, BTC_DECIMALS } from "../utils/amount-display";
import { rawTokenAmountToInput } from "../utils/send-amounts";

interface Props {
  origin: string;
  site: ConnectedSite;
  onDisconnect: (origin: string) => Promise<void> | void;
}

function capText(units: number | undefined, decimals: number): string {
  return units === undefined || units === null ? "" : rawTokenAmountToInput(String(units), decimals);
}

/** An empty input means "no cap". Throws on anything but a non-negative amount. */
function parseCap(text: string, decimals: number, invalid: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+)(?:\.(\d*))?$/.exec(trimmed);
  const frac = match?.[2] ?? "";
  const units = Number((match?.[1] ?? "") + frac.padEnd(decimals, "0"));
  if (!match || frac.length > decimals || !Number.isSafeInteger(units)) throw new Error(invalid);
  return units;
}

const CAPABILITY_TOGGLES: Array<{
  key: keyof SiteCapabilities;
  label: string;
  description: string;
}> = [
  {
    key: "readState",
    label: "See your address and balance",
    description: "Without asking each time. Never signs anything.",
  },
  {
    key: "signMessage",
    label: "Auto-sign messages",
    description: "Includes requests to sign in to the site.",
  },
  {
    key: "signArchMessageHash",
    label: "Auto-sign Arch transactions",
    description: "Includes ones the wallet can't read. Only for sites you fully trust.",
  },
  {
    key: "sendTransfer",
    label: "Auto-approve transfers",
    description:
      "ARCH and token transfers. The daily caps below still apply.",
  },
  {
    key: "signPsbt",
    label: "Auto-sign Bitcoin transactions",
    description:
      "The wallet still asks you to confirm large amounts.",
  },
];

export function ConnectedSiteRow({ origin, site, onDisconnect }: Props) {
  const permissions: SitePermissions = {
    ...DEFAULT_SITE_PERMISSIONS,
    ...(site.permissions ?? {}),
  };
  const [expanded, setExpanded] = useState(false);
  const handleTogglePermission = async (
    key: keyof SiteCapabilities,
    value: boolean,
  ) => {
    await walletStore.setSitePermissions(origin, { [key]: value });
  };

  const saveCaps = (caps: SiteSpendingCaps, password: string) =>
    walletStore.setSiteSpendingCaps(origin, caps, password);

  return (
    <div className="connected-site">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <a
            href={origin}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              fontSize: 14,
              fontWeight: 600,
              color: "var(--text-primary)",
              textDecoration: "none",
              overflowWrap: "anywhere",
            }}
          >
            {site.name || origin} {"\u2197"}
          </a>
          {site.name && site.name !== origin && <div className="asset-sub">{origin}</div>}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
          >
            {expanded ? "Hide" : "Manage"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-secondary connected-site-remove"
            onClick={() => onDisconnect(origin)}
          >
            Disconnect
          </button>
        </div>
      </div>

      {expanded && (
        <div
          style={{
            marginTop: 10,
            padding: 10,
            background: "var(--surface-card)",
            borderRadius: 8,
            border: "1px solid var(--border-primary)",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
            Capabilities. What this site can do without prompting.
          </div>
          {CAPABILITY_TOGGLES.map((t) => (
            <div
              key={t.key}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                padding: "6px 0",
                borderTop: "1px dashed var(--border-primary)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 500 }}>{t.label}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {t.description}
                </div>
              </div>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                <input
                  type="checkbox"
                  checked={!!permissions[t.key]}
                  onChange={(e) =>
                    handleTogglePermission(t.key, e.target.checked)
                  }
                />
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {permissions[t.key] ? "Auto" : "Prompt"}
                </span>
              </label>
            </div>
          ))}

          <SpendCapField
            title="Daily ARCH spend cap"
            description="ARCH transfers from this site are refused once they exceed the cap within 24 hours. Leave blank for no cap; set to 0 to block them all."
            unit="ARCH"
            inputMode="decimal"
            value={capText(permissions.spendingLimitSatsPerDay, ARCH_DECIMALS)}
            parse={(text) =>
              parseCap(text, ARCH_DECIMALS, "Enter an ARCH amount up to 9,000,000, or leave blank for no cap.")
            }
            onSave={(cap, password) => saveCaps({ spendingLimitSatsPerDay: cap }, password)}
          />
          <SpendCapField
            title="Daily Bitcoin spend cap"
            description="Bitcoin transactions from this site are refused once they exceed the cap within 24 hours, fees included."
            unit="BTC"
            inputMode="decimal"
            value={capText(permissions.btcSpendingLimitSatsPerDay, BTC_DECIMALS)}
            parse={(text) => parseCap(text, BTC_DECIMALS, "Enter a BTC amount, or leave blank for no cap.")}
            onSave={(cap, password) => saveCaps({ btcSpendingLimitSatsPerDay: cap }, password)}
          />
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 10 }}>
            With either cap set, token transfers and signatures the wallet can&apos;t put an amount on need your
            wallet password each time. Changing a cap needs it too. Disconnecting the site keeps its caps for the next
            time it connects.
          </div>
        </div>
      )}
    </div>
  );
}
