/**
 * One row of the Settings → Connected Sites list. Collapsed by
 * default; expanding reveals the Permission Center for that origin:
 *
 *   - Five capability toggles mirroring the SitePermissions struct:
 *     read state, sign message, sign Arch hash, send transfer,
 *     sign PSBT.
 *   - Daily spend caps in ARCH (stored as lamports) and sats. Empty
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

interface Props {
  origin: string;
  site: ConnectedSite;
  onDisconnect: (origin: string) => Promise<void> | void;
}

const LAMPORTS_PER_ARCH = 1_000_000_000;

function lamportsToArchString(lamports: number | undefined): string {
  if (lamports === undefined || lamports === null) return "";
  // Display with up to 9 decimals, trimming trailing zeros. We never
  // toFixed because lamports values can be exact powers of ten that
  // shouldn't display as "1.000000000".
  const whole = Math.floor(lamports / LAMPORTS_PER_ARCH);
  const frac = lamports % LAMPORTS_PER_ARCH;
  if (frac === 0) return whole.toString();
  const fracStr = frac.toString().padStart(9, "0").replace(/0+$/, "");
  return `${whole}.${fracStr}`;
}

/** An empty input means "no cap". Throws on anything but a non-negative ARCH amount. */
function parseArchCap(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const [whole, frac = ""] = trimmed.split(".");
  const lamports = Number(whole + frac.padEnd(9, "0"));
  if (!/^\d+(\.\d{0,9})?$/.test(trimmed) || !Number.isSafeInteger(lamports)) {
    throw new Error("Enter an ARCH amount up to 9,000,000, or leave blank for no cap.");
  }
  return lamports;
}

function parseSatsCap(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
    throw new Error("Enter a whole satoshi amount, or leave blank for no cap.");
  }
  return Number(trimmed);
}

const CAPABILITY_TOGGLES: Array<{
  key: keyof SiteCapabilities;
  label: string;
  description: string;
}> = [
  {
    key: "readState",
    label: "Read state",
    description: "getAccount / getBalance — never signs.",
  },
  {
    key: "signMessage",
    label: "Auto-sign messages",
    description: "Auto-approves Sign Message + SIWA challenges.",
  },
  {
    key: "signArchMessageHash",
    label: "Auto-sign Arch message hash",
    description: "Auto-approves raw 32-byte hash sign requests.",
  },
  {
    key: "sendTransfer",
    label: "Auto-approve transfers",
    description:
      "ARCH + APL token transfers. The daily caps below still apply.",
  },
  {
    key: "signPsbt",
    label: "Auto-sign PSBTs",
    description:
      "PSBT signing. The large-outflow gate still asks for confirmation when the spend exceeds the wallet's safety threshold.",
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
    <div
      style={{
        padding: "8px 0",
        borderBottom: "1px solid var(--border-primary)",
      }}
    >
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
              fontSize: 13,
              fontWeight: 500,
              color: "var(--color-primary-text)",
              textDecoration: "none",
              overflowWrap: "anywhere",
            }}
          >
            {site.name || origin} {"\u2197"}
          </a>
          <div
            style={{
              fontSize: 11,
              color: "var(--text-muted)",
              overflowWrap: "anywhere",
            }}
          >
            {origin}
          </div>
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
            className="btn btn-sm btn-danger"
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
            Capabilities — what this site can do without prompting.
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
            value={lamportsToArchString(permissions.spendingLimitSatsPerDay)}
            parse={parseArchCap}
            onSave={(cap, password) => saveCaps({ spendingLimitSatsPerDay: cap }, password)}
          />
          <SpendCapField
            title="Daily Bitcoin spend cap"
            description="Bitcoin transactions (PSBTs) from this site are refused once they exceed the cap within 24 hours, fees included."
            unit="sats"
            inputMode="numeric"
            value={permissions.btcSpendingLimitSatsPerDay?.toString() ?? ""}
            parse={parseSatsCap}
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
