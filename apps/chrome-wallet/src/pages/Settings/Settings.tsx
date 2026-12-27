import { useState, useEffect, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { AUTO_LOCK_OPTIONS, staysUnlockedWhenScreenLocks } from "../../state/auto-lock";
import { walletStore } from "../../state/wallet-store";
import { invalidateClientCache } from "../../utils/sdk";
import { truncateAddress } from "../../utils/format";
import { identityAddress, resolveAccountAddresses } from "../../state/account-addresses";
import { isViewingLegacyKey, legacyLocalKeyOn } from "../../state/local-account-keys";
import { NETWORK_NAME } from "../../components/LegacyAddressNotice";
import ShowRecoveryPhrase from "../../components/ShowRecoveryPhrase";
import { signerInfo } from "../../wallets/capabilities";
import CopyButton from "../../components/CopyButton";
import RecoverViaEmailCta from "../../components/RecoverViaEmailCta";
import ConfirmRecoveryEmail from "../../components/ConfirmRecoveryEmail";
import { getClient } from "../../utils/sdk";
import { mintHubSessionWithRecovery } from "../../session/hub-session-recovery";
import { CONFIRM_EXISTING, CONFIRM_UNFINISHED } from "../../recovery/confirm-copy";
import TestRecoveryEmailButton from "../../components/TestRecoveryEmailButton";
import { ConnectedSiteRow } from "../../components/ConnectedSiteRow";
import type { AccountAddress, ConnectedSite, NetworkId, OpenAsMode, WalletAccount } from "../../state/types";
import { DEFAULT_HUB_BASE_URL, isAllowedHubBaseUrl, isExternalAccount, isLocalAccount, isTurnkeyAccount, isWatchAccount } from "../../state/types";
import { APP_VERSION } from "../../utils/version";
import { isAnsEnabledForNetwork, openAnsManager } from "../../utils/name-service";
import DiagnosticsLogView from "../../components/DiagnosticsLogView";
import { isSentryAvailableForOptIn } from "../../utils/log";
import {
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from "../../utils/theme";
import ErrorBanner from "../../components/ErrorBanner";
import MainnetSwitchConfirm from "../../components/MainnetSwitchConfirm";
import { useMainnetSwitchConfirm } from "../../hooks/useMainnetSwitchConfirm";
import SegmentedControl from "../../components/SegmentedControl";
import PrimeAlertsToggle from "../../prime/PrimeAlertsToggle";

const NETWORKS: { id: NetworkId; label: string }[] = [
  { id: "testnet4", label: "Testnet4" },
  { id: "mainnet", label: "Mainnet" },
];

const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" },
];

const OPEN_AS_OPTIONS: { id: OpenAsMode; label: string }[] = [
  { id: "popup", label: "Popup" },
  { id: "sidepanel", label: "Side Panel" },
];

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function addressRecordLabel(record: AccountAddress): string {
  const payment = record.purposes.includes("payment");
  const ordinals = record.purposes.includes("ordinals");
  if (payment && ordinals) return "Bitcoin Address";
  return payment ? "Payment Address" : "Ordinals Address";
}

function accountAuthLabel(account: WalletAccount): string {
  return signerInfo(account).label;
}

function accountAuthTone(account: WalletAccount): { background: string; color: string } {
  if (isWatchAccount(account)) {
    return {
      background: "color-mix(in srgb, var(--text-muted) 12%, transparent)",
      color: "var(--text-secondary)",
    };
  }
  if (isExternalAccount(account)) {
    return {
      background: "color-mix(in srgb, var(--color-warning) 16%, transparent)",
      color: "var(--color-warning-text)",
    };
  }
  return account.authMethod === "email"
    ? {
        background: "color-mix(in srgb, var(--color-usd) 12%, transparent)",
        color: "var(--color-usd-text)",
      }
    : {
        background: "color-mix(in srgb, var(--color-positive) 12%, transparent)",
        color: "var(--color-positive-text)",
      };
}

export default function Settings() {
  const navigate = useNavigate();
  const { activeAccount, state, setNetwork, lock, refresh, setAutoLockMinutes } = useWallet();
  const mainnetGate = useMainnetSwitchConfirm(setNetwork);
  const [connectedSites, setConnectedSites] = useState<Record<string, ConnectedSite>>({});
  const [showReset, setShowReset] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [themePref, setThemePref] = useState<ThemePreference>("system");

  const [hubBaseUrl, setHubBaseUrl] = useState(state.hubBaseUrl || DEFAULT_HUB_BASE_URL);
  const [hubApiKey, setHubApiKey] = useState(state.hubApiKey || "");
  const [hubSaved, setHubSaved] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);


  const [pwOld, setPwOld] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  const btcAddressRecords = useMemo(
    () => activeAccount ? resolveAccountAddresses(activeAccount, state.network).records : [],
    [activeAccount, state.network]
  );

  const legacyKey = activeAccount && legacyLocalKeyOn(activeAccount, state.network);
  const viewingLegacyKey = !!activeAccount && isViewingLegacyKey(activeAccount, state.network);

  useEffect(() => {
    setConnectedSites(state.connectedSites);
  }, [state.connectedSites]);

  useEffect(() => {
    void getThemePreference().then(setThemePref);
  }, []);

  const handleThemeChange = useCallback((pref: ThemePreference) => {
    setThemePref(pref);
    void setThemePreference(pref);
  }, []);

  useEffect(() => {
    setHubBaseUrl(state.hubBaseUrl || DEFAULT_HUB_BASE_URL);
    setHubApiKey(state.hubApiKey || "");
  }, [state.hubBaseUrl, state.hubApiKey]);


  const handleSaveHubConfig = useCallback(async () => {
    setHubError(null);
    const trimmed = hubBaseUrl.trim();
    if (state.network === "mainnet" && !isHttpsUrl(trimmed)) {
      setHubError("Mainnet requires an HTTPS Hub URL");
      return;
    }
    if (!isAllowedHubBaseUrl(trimmed)) {
      setHubError(
        "Hub URL not allowed. Use hub.arch.network or a vetted *.arch.network host.",
      );
      return;
    }
    try {
      await walletStore.setHubConfig(trimmed, hubApiKey.trim());
    } catch (err: any) {
      setHubError(err?.message || "Failed to save Hub config");
      return;
    }
    invalidateClientCache();
    setHubSaved(true);
    setTimeout(() => setHubSaved(false), 2000);
  }, [hubBaseUrl, hubApiKey, state.network]);


  const handleDisconnect = useCallback(async (origin: string) => {
    await walletStore.disconnectSite(origin);
    setConnectedSites((prev) => {
      const next = { ...prev };
      delete next[origin];
      return next;
    });
  }, []);

  const handleReset = useCallback(async () => {
    await walletStore.reset();
    window.location.reload();
  }, []);

  const handleSwitchWallet = useCallback(async (accountId: string) => {
    await walletStore.setActiveAccount(accountId);
    await refresh();
  }, [refresh]);

  /**
   * Disconnect a linked external wallet.
   *
   * "Disconnect" = remove the link from Arch Wallet's local state only.
   * The user's Xverse / UniSat wallet (and the funds inside it) is
   * untouched -- we never held its keys to begin with. The Hub-side
   * link record persists too; the user can re-link the same address
   * later and get the same `linkedWalletId` back.
   *
   * Last-wallet edge case: if this is the only wallet on the device,
   * `walletStore.forgetAccount` wipes the keystore and routes the next
   * mount back to Onboarding. Surface that in the confirm copy so the
   * user isn't surprised by the reset.
   */
  const handleDisconnectWallet = useCallback(
    async (account: WalletAccount) => {
      const providerLabel = accountAuthLabel(account);
      const isLast = state.accounts.length === 1;
      const message = isLast
        ? `Disconnect "${account.label}" (${providerLabel})?\n\n` +
          `This is your only wallet, so Arch Wallet will reset to onboarding on this device.\n\n` +
          `Your ${providerLabel} wallet itself is unaffected — you can re-link it anytime.`
        : `Disconnect "${account.label}" (${providerLabel})?\n\n` +
          `This only removes the link from Arch Wallet on this device. ` +
          `Your ${providerLabel} wallet (and its funds) is unaffected — you can re-link it anytime.`;
      if (!window.confirm(message)) return;
      await walletStore.forgetAccount(account.id);
      await refresh();
    },
    [refresh, state.accounts.length],
  );

  const handleChangePassword = useCallback(async () => {
    setPwError(null);
    setPwSaved(false);
    if (pwNew.length < 8) {
      setPwError("New password must be at least 8 characters");
      return;
    }
    if (pwNew !== pwConfirm) {
      setPwError("Passwords do not match");
      return;
    }
    try {
      await walletStore.changePassword(pwOld, pwNew);
      setPwSaved(true);
      setPwOld("");
      setPwNew("");
      setPwConfirm("");
      setTimeout(() => setPwSaved(false), 2000);
    } catch (e: any) {
      setPwError(e?.name === "WrongPasswordError" ? "Current password is incorrect" : e?.message || "Failed to change password");
    }
  }, [pwOld, pwNew, pwConfirm]);

  const siteEntries = Object.entries(connectedSites);

  return (
    <>
      <div className="section">
        <div className="section-title">Network</div>
        <div className="card">
          <SegmentedControl
            label="Network"
            options={NETWORKS}
            value={state.network}
            onSelect={(id) => void mainnetGate.request(id, state.network)}
          />
          {mainnetGate.confirming && (
            <MainnetSwitchConfirm
              variant="inline"
              style={{ marginTop: 10 }}
              onConfirm={() => void mainnetGate.confirm()}
              onCancel={mainnetGate.cancel}
            />
          )}
        </div>
      </div>

      <div className="section">
        <div className="section-title">Appearance</div>
        <div className="card">
          <SegmentedControl
            label="Theme"
            options={THEME_OPTIONS}
            value={themePref}
            onSelect={handleThemeChange}
          />
          <div style={{ marginTop: 8, fontSize: 11, color: "var(--text-muted)" }}>
            System follows your device's light/dark setting.
          </div>
        </div>
      </div>

      <div className="section">
        <div className="section-title">Security</div>
        <div className="card">
          <div style={{ marginBottom: 12 }}>
            <div className="input-label" style={{ marginBottom: 4 }}>Auto-lock</div>
            <select
              className="input"
              value={state.autoLockMinutes ?? 60}
              onChange={(e) => setAutoLockMinutes(Number(e.target.value))}
              style={{ width: "100%", boxSizing: "border-box" }}
            >
              {AUTO_LOCK_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <div style={{ marginTop: 4, fontSize: 11, color: "var(--text-muted)" }}>
              Locks the wallet after this much inactivity.
              {staysUnlockedWhenScreenLocks(state.autoLockMinutes ?? 60)
                ? " Locking your screen won't lock it. Quitting the browser will."
                : " Locking your screen or quitting the browser locks it too."}
            </div>
          </div>

          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>Change password</summary>
            <div style={{ marginTop: 8 }}>
              {pwError && <ErrorBanner message={pwError} style={{ marginBottom: 8 }} />}
              {pwSaved && (
                <div style={{ marginBottom: 8, color: "var(--success)", fontSize: 12 }}>Password changed</div>
              )}
              <input
                className="input"
                type="password"
                placeholder="Current password"
                value={pwOld}
                onChange={(e) => setPwOld(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box", marginBottom: 6 }}
              />
              <input
                className="input"
                type="password"
                placeholder="New password"
                value={pwNew}
                onChange={(e) => setPwNew(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box", marginBottom: 6 }}
              />
              <input
                className="input"
                type="password"
                placeholder="Confirm new password"
                value={pwConfirm}
                onChange={(e) => setPwConfirm(e.target.value)}
                style={{ width: "100%", boxSizing: "border-box", marginBottom: 6 }}
              />
              <button className="btn btn-sm btn-primary" onClick={handleChangePassword}>
                Update password
              </button>
            </div>
          </details>

          <button className="btn btn-secondary btn-full" onClick={lock} style={{ marginBottom: 8 }}>
            Lock wallet
          </button>
          {/* Turnkey wallets only: a seed wallet has nothing on the Hub
              to recover, and its email actions would lead nowhere.
              Same OTP flow services both wallet types now -- passkey
              wallets get a fresh authenticator, email wallets get a
              fresh IndexedDB session. The button is hidden only when
              there's no active account (e.g. mid-migration).

              We pin to the active account so the Hub returns only
              this wallet's candidates, skipping the wallet-picker
              step when there's a single match. */}
          {isTurnkeyAccount(activeAccount) && (
            <>
              <RecoverViaEmailCta
                pinToActiveAccount
                resourceId={activeAccount.turnkeyResourceId}
                label={
                  activeAccount.authMethod === "passkey"
                    ? "Add or replace passkey"
                    : "Re-verify email signing"
                }
                title={
                  activeAccount.authMethod === "passkey"
                    ? "Use email recovery to attach a new passkey to this wallet"
                    : "Re-bootstrap this email wallet's signing session via OTP"
                }
              />
              {/* Deliverability probe -- lives next to the recovery
                  CTA so users naturally test it while they're already
                  thinking about recovery. The button is its own
                  component because the status-row state machine is
                  big enough to warrant separation. */}
              <TestRecoveryEmailButton
                email={activeAccount.recoveryEmail}
                resourceId={activeAccount.turnkeyResourceId}
              />
              <RecoveryEmailConfirmPanel account={activeAccount} network={state.network} />
            </>
          )}
        </div>
      </div>

      <div className="section">
        <div className="section-title">Open Wallet As</div>
        <div className="card">
          <SegmentedControl
            label="Open wallet as"
            options={OPEN_AS_OPTIONS}
            value={state.openAs}
            onSelect={(mode) => void walletStore.setOpenAs(mode)}
          />
          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "8px 0 0" }}>
            Popup opens in a window you can resize. Side panel stays docked while you browse.
          </p>
        </div>
      </div>

      <PrimeAlertsToggle />

      <div className="section">
        <div className="section-title">Wallets ({state.accounts.length})</div>
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          {state.accounts.map((acct: WalletAccount) => {
            const isActive = acct.id === state.activeAccountId;
            const badgeTone = accountAuthTone(acct);
            // The address for the current network, matching the account
            // switcher; `acct.btcAddress` may be the other network's.
            const walletAddress = identityAddress(acct, state.network);
            // Only external (Xverse / UniSat) wallets get the disconnect
            // affordance: those are pure links to user-owned wallets we
            // never held keys for, so "disconnect" is a clean operation.
            // Removing passkey/email wallets is a much riskier action
            // (only doable via the existing Reset flow) and intentionally
            // not exposed inline here.
            const canDisconnect = isExternalAccount(acct);
            return (
              <div
                key={acct.id}
                style={{
                  display: "flex",
                  alignItems: "stretch",
                  borderBottom: "1px solid var(--border-primary)",
                  background: isActive ? "color-mix(in srgb, var(--color-primary) 8%, transparent)" : "transparent",
                }}
              >
                <button
                  onClick={() => handleSwitchWallet(acct.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flex: 1,
                    minWidth: 0,
                    padding: "10px 12px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                    color: "inherit",
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: isActive ? "var(--success)" : "var(--border-primary)",
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflowWrap: "anywhere" }}>
                      {acct.label}
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: "1px 5px",
                          borderRadius: 4,
                          background: badgeTone.background,
                          color: badgeTone.color,
                          letterSpacing: 0.5,
                          textTransform: "uppercase",
                        }}
                      >
                        {accountAuthLabel(acct)}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {walletAddress ? truncateAddress(walletAddress, 10) : "No address on this network"}
                    </div>
                  </div>
                  {isActive && (
                    <span style={{ fontSize: 11, color: "var(--color-primary-text)", fontWeight: 700 }}>Active</span>
                  )}
                </button>
                {canDisconnect && (
                  <button
                    onClick={() => handleDisconnectWallet(acct)}
                    title={`Disconnect ${acct.label}`}
                    aria-label={`Disconnect ${acct.label}`}
                    style={{
                      padding: "0 12px",
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                      color: "var(--text-muted)",
                      fontSize: 18,
                      lineHeight: 1,
                      flexShrink: 0,
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
          <button
            onClick={() => navigate("/add-wallet")}
            style={{
              display: "block",
              width: "100%",
              padding: "10px 12px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              color: "var(--color-primary-text)",
              fontWeight: 600,
              fontSize: 13,
              textAlign: "center",
            }}
          >
            + Add Wallet
          </button>
          <button
            onClick={() => navigate("/import")}
            style={{
              display: "block",
              width: "100%",
              padding: "6px 12px 4px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              color: "var(--color-primary-text)",
              fontWeight: 600,
              fontSize: 13,
              textAlign: "center",
            }}
          >
            + Import a seed phrase
          </button>
          <button
            onClick={() => navigate("/add-watch")}
            style={{
              display: "block",
              width: "100%",
              padding: "6px 12px 10px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              color: "var(--text-muted)",
              fontWeight: 500,
              fontSize: 12,
              textAlign: "center",
            }}
          >
            + Add Watch-Only Address
          </button>
        </div>
      </div>

      {activeAccount && (
        <div className="section">
          <div className="section-title">Active Wallet Details</div>
          <div className="card">
            <div style={{ marginBottom: 8 }}>
              <div className="input-label">Label</div>
              <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                {activeAccount.label}
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: "1px 5px",
                    borderRadius: 4,
                    background: accountAuthTone(activeAccount).background,
                    color: accountAuthTone(activeAccount).color,
                    letterSpacing: 0.5,
                    textTransform: "uppercase",
                  }}
                >
                  {accountAuthLabel(activeAccount)}
                </span>
              </div>
            </div>
            {btcAddressRecords.length === 0 && (
              <div style={{ marginBottom: 8 }}>
                <div className="input-label">Bitcoin Address</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>No address on this network.</div>
              </div>
            )}
            {btcAddressRecords.map((r) => (
              <div style={{ marginBottom: 8 }} key={r.address}>
                <div className="input-label">{addressRecordLabel(r)}</div>
                <div className="address-chip address-chip-wrap">
                  <span className="mono address-chip-value" style={{ fontSize: 11 }}>
                    {r.address}
                  </span>
                  <CopyButton text={r.address} />
                </div>
              </div>
            ))}
            <div>
              <div className="input-label">Public Key</div>
              <div className="address-chip address-chip-wrap">
                <span className="mono address-chip-value" style={{ fontSize: 11 }}>
                  {truncateAddress(activeAccount.publicKeyHex, 12)}
                </span>
                <CopyButton text={activeAccount.publicKeyHex} />
              </div>
            </div>
            {legacyKey && (
              <div style={{ marginTop: 8 }}>
                <div className="input-label">Previous {NETWORK_NAME[state.network]} Address</div>
                <div className="address-chip address-chip-wrap">
                  <span className="mono address-chip-value" style={{ fontSize: 11 }}>
                    {legacyKey.btcAddress}
                  </span>
                </div>
                <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "6px 0" }}>
                  Shown by earlier versions. Don't receive here again. View it to move out anything it still holds.
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-full"
                  onClick={() => void walletStore.setViewLegacyLocalKey(activeAccount.id, !viewingLegacyKey)}
                >
                  {viewingLegacyKey ? "Back to current address" : "View previous address"}
                </button>
              </div>
            )}
            {isTurnkeyAccount(activeAccount) && (
              <button
                type="button"
                className="btn btn-secondary btn-full"
                style={{ marginTop: 12 }}
                onClick={() => navigate("/export")}
              >
                Export seed or private key
              </button>
            )}
            {isLocalAccount(activeAccount) && <ShowRecoveryPhrase key={activeAccount.id} accountId={activeAccount.id} />}
          </div>
        </div>
      )}

      <div className="section">
        <div className="section-title">Contacts ({state.contacts?.length ?? 0})</div>
        {(!state.contacts || state.contacts.length === 0) ? (
          <div className="card">
            <div style={{ color: "var(--text-muted)", fontSize: 12, textAlign: "center", padding: 8 }}>
              No saved contacts yet
            </div>
          </div>
        ) : (
          <div className="card">
            {state.contacts.map((c) => (
              <div key={`${c.address}-${c.network}-${c.mint || ""}`} className="contact-card">
                <div className="contact-avatar">{c.label.slice(0, 2).toUpperCase()}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="contact-name">{c.label}</div>
                  <div className="contact-addr mono">{truncateAddress(c.address, 10)}</div>
                </div>
                <button
                  className="btn btn-sm btn-secondary"
                  onClick={() =>
                    walletStore.removeContact({ address: c.address, network: c.network, mint: c.mint }).then(refresh)
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {isAnsEnabledForNetwork(state.network) && (
        <div className="section">
          <div className="section-title">Arch Name Service</div>
          <button
            type="button"
            className="card ans-manager-card"
            onClick={() => void openAnsManager("names")}
          >
            <span className="ans-manager-icon" aria-hidden="true">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M3 12h18" />
                <path d="M12 3a14 14 0 0 1 0 18" />
                <path d="M12 3a14 14 0 0 0 0 18" />
              </svg>
            </span>
            <span className="ans-manager-copy">
              <span className="ans-manager-title">Manage .arch names</span>
              <span className="ans-manager-description">
                Register, manage, and trade names on testnet
              </span>
            </span>
            <span className="ans-manager-open" aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M7 17 17 7" />
                <path d="M7 7h10v10" />
              </svg>
            </span>
          </button>
        </div>
      )}

      <div className="section">
        <div className="section-title">
          Connected Sites ({siteEntries.length})
          <span style={{ marginLeft: 6, fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>
            (your dapp bookmarks)
          </span>
        </div>
        {siteEntries.length === 0 ? (
          <div className="card">
            <div style={{ color: "var(--text-muted)", fontSize: 12, textAlign: "center", padding: 8 }}>
              No connected sites
            </div>
          </div>
        ) : (
          <div className="card">
            {siteEntries.map(([origin, site]) => (
              <ConnectedSiteRow
                key={origin}
                origin={origin}
                site={site}
                onDisconnect={handleDisconnect}
              />
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <button
          onClick={() => setShowAdvanced((v) => !v)}
          style={{
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textDecoration: "underline",
          }}
        >
          {showAdvanced ? "Hide advanced settings" : "Show advanced settings"}
        </button>
      </div>

      {showAdvanced && (
        <>
          {/*
            Indexer config UI was here. Removed in Phase B.2 -- the
            wallet now routes every indexer read/write through the
            Wallet Hub proxy (no key ships in the bundle), so the
            old `indexerBaseUrl` / `indexerApiKey` fields are
            effectively dead for normal users. The fields remain in
            wallet state for the rare `WXT_USE_DIRECT_INDEXER=true`
            rebuild scenario (rollback escape hatch); editing them
            then requires Chrome DevTools.
          */}

          <div className="section">
            <div className="section-title">Wallet Hub API</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              Turnkey, signing requests, custodial BTC sends, recovery.
            </div>
            <div className="card">
              {hubError && <ErrorBanner message={hubError} style={{ marginBottom: 8 }} />}
              <div style={{ marginBottom: 8 }}>
                <label
                  className="input-label"
                  htmlFor="settings-hub-base-url"
                  style={{ display: "block", marginBottom: 4 }}
                >
                  Base URL
                </label>
                <input
                  id="settings-hub-base-url"
                  className="input"
                  type="text"
                  value={hubBaseUrl}
                  onChange={(e) => setHubBaseUrl(e.target.value)}
                  placeholder={DEFAULT_HUB_BASE_URL}
                  style={{ width: "100%", boxSizing: "border-box" }}
                />
                {state.network === "mainnet" && !isHttpsUrl(hubBaseUrl) && (
                  <div style={{ marginTop: 4, fontSize: 11, color: "var(--color-negative-text)" }}>
                    Mainnet requires HTTPS.
                  </div>
                )}
                {hubBaseUrl.trim() !== "" && !isAllowedHubBaseUrl(hubBaseUrl.trim()) && (
                  <div style={{ marginTop: 4, fontSize: 11, color: "var(--color-negative-text)" }}>
                    Host not in allowlist. Use hub.arch.network or a *.arch.network host.
                  </div>
                )}
              </div>
              <div style={{ marginBottom: 10 }}>
                <label
                  className="input-label"
                  htmlFor="settings-hub-api-key"
                  style={{ display: "block", marginBottom: 4 }}
                >
                  API Key
                </label>
                <input
                  id="settings-hub-api-key"
                  className="input"
                  type="password"
                  value={hubApiKey}
                  onChange={(e) => setHubApiKey(e.target.value)}
                  placeholder="Enter your Hub API key"
                  style={{ width: "100%", boxSizing: "border-box" }}
                />
              </div>
              <button
                className={`btn btn-sm ${hubSaved ? "btn-primary" : "btn-secondary"}`}
                onClick={handleSaveHubConfig}
                style={{ width: "100%" }}
              >
                {hubSaved ? "Saved" : "Save Hub Settings"}
              </button>
            </div>
          </div>

          <div className="section">
            <div className="section-title">Diagnostics</div>
            <div className="card">
              {isSentryAvailableForOptIn() ? (
                <>
                  <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={state.sentryOptIn ?? false}
                      onChange={(e) => walletStore.setSentryOptIn(e.target.checked)}
                    />
                    <span style={{ fontSize: 13 }}>Send anonymous error reports</span>
                  </label>
                  <p style={{ marginTop: 4, fontSize: 11, color: "var(--text-muted)" }}>
                    Off by default. We never collect addresses, keys, or transaction contents.
                  </p>
                </>
              ) : null}
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: isSentryAvailableForOptIn() ? 12 : 0,
                }}
              >
                <input
                  type="checkbox"
                  checked={state.debugMode ?? false}
                  onChange={(e) => walletStore.setDebugMode(e.target.checked)}
                />
                <span style={{ fontSize: 13 }}>Debug mode (verbose logs)</span>
              </label>
              {state.debugMode ? (
                <div style={{ marginTop: 12 }}>
                  <DiagnosticsLogView />
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}

      <div className="section">
        <div className="section-title">Danger zone</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {!showReset ? (
            <button
              className="btn btn-secondary btn-full"
              style={{ color: "var(--color-negative-text)" }}
              onClick={() => setShowReset(true)}
            >
              Reset Wallet
            </button>
          ) : (
            <div className="card" style={{ borderColor: "var(--danger)" }}>
              <p style={{ fontSize: 12, marginBottom: 8, color: "var(--color-negative-text)" }}>
                This erases the encrypted keystore and all local data from this extension.
                {state.accounts.some(isTurnkeyAccount) &&
                  " Make sure your recovery email/passkey access is working before resetting."}
              </p>
              {state.accounts.some(isLocalAccount) && (
                <p style={{ fontSize: 12, marginBottom: 8, color: "var(--color-negative-text)", fontWeight: 600 }}>
                  Your recovery phrase is stored only here and will be deleted too. If you haven't backed it up, you
                  will permanently lose that wallet and its funds.
                </p>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => setShowReset(false)}>
                  Cancel
                </button>
                <button className="btn btn-sm btn-danger" style={{ flex: 1 }} onClick={handleReset}>
                  Confirm Reset
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div style={{ textAlign: "center", padding: "16px 0", color: "var(--text-muted)", fontSize: 11 }}>
        Arch Wallet v{APP_VERSION} &middot; Powered by Wallet Hub
      </div>
    </>
  );
}

function RecoveryEmailConfirmPanel({
  account,
  network,
}: {
  account: WalletAccount;
  network: NetworkId;
}) {
  const [email, setEmail] = useState(account.recoveryEmail ?? "");
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [pending, setPending] = useState(false);
  const [client, setClient] = useState<Awaited<ReturnType<typeof getClient>> | null>(null);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await mintHubSessionWithRecovery(account, network);
        const hub = await getClient();
        const status = await hub.getRecoveryEmailStatus();
        if (cancelled) return;
        setClient(hub);
        setNeedsConfirmation(status.needsConfirmation);
        setPending(Boolean(status.pendingEmailMasked));
      } catch {
        if (!cancelled) setNeedsConfirmation(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account, network]);

  return (
    <div style={{ marginTop: 12 }}>
      {needsConfirmation && (
        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: "0 0 8px" }}>{CONFIRM_EXISTING}</p>
      )}
      {pending && (
        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: "0 0 8px" }}>{CONFIRM_UNFINISHED}</p>
      )}
      {message && <p style={{ fontSize: 12, color: "var(--success)" }}>{message}</p>}
      {!open ? (
        <button className="btn btn-secondary btn-full" type="button" onClick={() => setOpen(true)}>
          {needsConfirmation ? "Confirm recovery email" : "Change recovery email"}
        </button>
      ) : (
        <>
          <label className="input-label" htmlFor="settings-recovery-email">Recovery email</label>
          <input
            id="settings-recovery-email"
            className="input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ width: "100%", boxSizing: "border-box", marginBottom: 8 }}
          />
          {client && email.trim() && (
            <ConfirmRecoveryEmail
              key={email.trim()}
              client={client}
              email={email.trim()}
              account={account}
              onConfirmed={() => {
                const confirmed = email.trim().toLowerCase();
                void walletStore.updateAccount(account.id, { recoveryEmail: confirmed });
                setNeedsConfirmation(false);
                setPending(false);
                setOpen(false);
                setMessage("Recovery email confirmed.");
              }}
              onChangeEmail={() => setEmail("")}
            />
          )}
          {error && <ErrorBanner message={error} />}
          {client && pending && (
            <button
              className="btn btn-link"
              type="button"
              onClick={() => {
                setError(null);
                void client.cancelRecoveryEmailConfirm().then(() => {
                  setOpen(false);
                  setPending(false);
                  setMessage("Pending recovery email cancelled.");
                  void client.getRecoveryEmailStatus().then((status) => {
                    setNeedsConfirmation(status.needsConfirmation);
                    setPending(Boolean(status.pendingEmailMasked));
                  });
                }).catch((e: unknown) => {
                  setError(e instanceof Error ? e.message : "Could not keep the current email");
                });
              }}
            >
              Keep current email
            </button>
          )}
        </>
      )}
    </div>
  );
}
