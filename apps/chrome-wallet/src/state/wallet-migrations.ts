/**
 * Upgrades of the decrypted wallet state, run by the service worker's
 * `wallet-vault.ts` every time it reads the state.
 */
import {
  type AccountAddress,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_HUB_API_KEY,
  DEFAULT_HUB_BASE_URL,
  DEFAULT_SITE_PERMISSIONS,
  DEFAULT_STATE,
  type StoredState,
  isAllowedHubBaseUrl,
  isAllowedIndexerBaseUrl,
} from "./types";
import { deriveArchAccountAddress } from "../utils/arch-address";
import { INDEXER_BASE_URL, DEFAULT_INDEXER_API_KEY } from "../utils/explorer-config";
import { migrateLocalAccount } from "./local-account-keys";

const LEGACY_EC2_HUB_BASE_URL = "http://44.222.123.237:3005";
/**
 * Old chrome-wallet builds shipped a literal hub API key in source.
 * That key has been rotated; this constant is kept ONLY so the
 * migration in `migrateApiConfig` can recognize and overwrite stale
 * values still sitting in users' encrypted state on upgrade. Do not
 * use this for any new requests.
 */
const LEGACY_HUB_API_KEY = "D3DqTHT1JgTAzyYWiZmZ0KWjKJ-f_Tiilw_VtrW9Wog";
const ROTATED_LEAKED_HUB_API_KEY = "OZfoD0ZJh6kQpd3Lr4TvLbnocS2g_eooZlQ7VEfbE4M";

/**
 * The Indexer API key shipped hardcoded in `explorer-config.ts` for
 * extension builds v0.1.5 – v0.2.0 (commit fa31425 → f060c54). It
 * was removed from source in May 2026 (f060c54) and rotated at the
 * Indexer admin, but every install from that era still has the
 * leaked value sitting in their encrypted wallet state. The
 * lookup `state.indexerApiKey || DEFAULT_INDEXER_API_KEY` picks
 * the persisted (leaked) one over the build-time (rotated) one,
 * so those users now share a quota with every leaked-bundle in
 * the wild and get rate-limited on basic reads (BTC history,
 * Arch RPC, fee estimates).
 *
 * Mirroring the LEGACY_HUB_API_KEY / ROTATED_LEAKED_HUB_API_KEY
 * pattern: we keep the literal here so the migration in
 * migrateApiConfig can recognize and snap it forward to the
 * current build-time default. Do not use this constant for any
 * new requests.
 */
export const LEAKED_INDEXER_API_KEY =
  "arch_live_28FvKem4QudQx0uczFunu4plqIo1rwWpiajtkrkj2PVhSllF";

/**
 * One-shot migration from the legacy single-API config (apiBaseUrl/apiKey,
 * which targeted the Wallet Hub) to the new split config:
 *   - hubBaseUrl/hubApiKey   -> Turnkey + signing-requests + custodial BTC
 *   - indexerBaseUrl/indexerApiKey -> Arch Explorer Indexer (reads, faucet, BTC, RPC)
 */
export function migrateApiConfig(state: any): boolean {
  let migrated = false;

  if (state.apiBaseUrl !== undefined || state.apiKey !== undefined) {
    if (!state.hubBaseUrl) state.hubBaseUrl = state.apiBaseUrl || DEFAULT_HUB_BASE_URL;
    if (!state.hubApiKey) state.hubApiKey = state.apiKey || DEFAULT_HUB_API_KEY;
    delete state.apiBaseUrl;
    delete state.apiKey;
    migrated = true;
  }

  if (!state.hubBaseUrl) {
    state.hubBaseUrl = DEFAULT_HUB_BASE_URL;
    migrated = true;
  } else if (state.hubBaseUrl === LEGACY_EC2_HUB_BASE_URL) {
    state.hubBaseUrl = DEFAULT_HUB_BASE_URL;
    migrated = true;
  } else if (!isAllowedHubBaseUrl(state.hubBaseUrl)) {
    // Defence-in-depth: a pre-allowlist build may have persisted an
    // arbitrary Hub URL the user typed into Settings. Snap it back
    // on read so any subsequent Hub call goes to a vetted host.
    // This covers both legacy installs and the "user pasted a
    // phishing URL between releases" case.
    state.hubBaseUrl = DEFAULT_HUB_BASE_URL;
    migrated = true;
  }
  // Compared, not just assigned: a build without keys defaults to "", and
  // reporting "" -> "" as a migration rewrites the keystore on every read,
  // which every open wallet page answers with another read.
  if (!state.hubApiKey && state.hubApiKey !== DEFAULT_HUB_API_KEY) {
    state.hubApiKey = DEFAULT_HUB_API_KEY;
    migrated = true;
  } else if (
    state.hubApiKey === LEGACY_HUB_API_KEY ||
    state.hubApiKey === ROTATED_LEAKED_HUB_API_KEY
  ) {
    state.hubApiKey = DEFAULT_HUB_API_KEY;
    migrated = true;
  }

  if (!state.indexerBaseUrl) {
    state.indexerBaseUrl = INDEXER_BASE_URL;
    migrated = true;
  } else if (!isAllowedIndexerBaseUrl(state.indexerBaseUrl)) {
    // Defence-in-depth: a pre-allowlist build may have persisted an
    // arbitrary Indexer URL the user entered. Snap it back
    // on read so any subsequent direct-indexer call goes to a vetted host.
    state.indexerBaseUrl = INDEXER_BASE_URL;
    migrated = true;
  }
  if (!state.indexerApiKey && state.indexerApiKey !== DEFAULT_INDEXER_API_KEY) {
    state.indexerApiKey = DEFAULT_INDEXER_API_KEY;
    migrated = true;
  } else if (state.indexerApiKey === LEAKED_INDEXER_API_KEY) {
    // Snap users off the v0.1.5–v0.2.0 hardcoded key that shipped
    // publicly in the wild. Anyone still on it is sharing quota
    // with every leaked bundle and seeing rate-limited reads.
    state.indexerApiKey = DEFAULT_INDEXER_API_KEY;
    migrated = true;
  }

  return migrated;
}

function isAccountAddressRecord(r: any): r is AccountAddress {
  return (
    typeof r?.address === "string" &&
    r.address.length > 0 &&
    (r.network === "mainnet" || r.network === "testnet4") &&
    Array.isArray(r.purposes) &&
    r.purposes.length > 0 &&
    r.purposes.every((p: unknown) => p === "payment" || p === "ordinals") &&
    typeof r.addressType === "string" &&
    typeof r.chainVerified === "boolean"
  );
}

/**
 * Run all account- and config-shape migrations once on read. Called
 * both from getState (for legacy installs) and from the seal/unlock
 * paths.
 */
export function migrateState(stateInput: any): { state: StoredState; migrated: boolean } {
  const state = { ...DEFAULT_STATE, ...stateInput };
  let migrated = false;

  // Builds that stored no network ran on testnet4, so a wallet from one
  // stays there. Only new wallets start on `DEFAULT_STATE.network`.
  if (!stateInput?.network) {
    const isExistingWallet = state.initialized || state.accounts.length > 0;
    state.network = isExistingWallet ? "testnet4" : DEFAULT_STATE.network;
    migrated = true;
  }

  // v5 -> v5.1: drop Magic Eden linked wallets.
  //
  // Magic Eden discontinued their Bitcoin wallet, so any
  // `externalProvider === "magiceden"` rows no longer have a working
  // sign path here. We never controlled the keys for those rows in the
  // first place (they live inside Magic Eden's wallet), so this is a
  // local cleanup -- the user can re-link via Xverse / UniSat if they
  // want a usable wallet on this device. Rebind `activeAccountId` if
  // we just removed whatever was active so the loaded state stays
  // consistent.
  const beforeAccounts = state.accounts.length;
  state.accounts = state.accounts.filter(
    (a: any) => a?.externalProvider !== "magiceden",
  );
  if (state.accounts.length !== beforeAccounts) {
    migrated = true;
    if (
      state.activeAccountId &&
      !state.accounts.some((a: any) => a.id === state.activeAccountId)
    ) {
      state.activeAccountId = state.accounts[0]?.id ?? null;
    }
  }

  for (const acct of state.accounts) {
    if (!acct.kind) {
      acct.kind = "turnkey";
      migrated = true;
    }
    // v3 -> v4: derive authMethod from the deprecated isCustodial flag.
    //
    // Naïve mapping (which we previously shipped) was:
    //   isCustodial === true  -> "email"
    //   isCustodial === false -> "passkey"
    //
    // That's wrong for legacy custodial wallets: those used parent-org
    // server-held keys and never had an email registered on Turnkey,
    // so blanket-promoting them to "email" lands the user in a
    // SessionBootstrapper they can't escape (no email -> no OTP ->
    // no session). The new mapping is:
    //
    //   isCustodial === true  + recoveryEmail set      -> "email"
    //   isCustodial === true  + recoveryEmail absent   -> "passkey" *
    //   isCustodial === false                          -> "passkey"
    //
    // (*) Passkey is the least-broken default for orphaned legacy
    //     custodial wallets -- they don't HAVE a passkey either, but
    //     this path lets the wallet load to the dashboard where the
    //     user can pick "Forget this wallet" or "Recover via email"
    //     instead of being trapped on the email-OTP gate. Long term,
    //     a dedicated "orphan" authMethod with a focused "this wallet
    //     predates the new auth model -- re-create" screen would be
    //     better than smuggling it under "passkey".
    if (!acct.authMethod) {
      if ((acct as any).isCustodial === true && acct.recoveryEmail) {
        acct.authMethod = "email";
      } else {
        acct.authMethod = "passkey";
      }
      migrated = true;
    }
    if ((acct as any).isCustodial !== undefined) {
      delete (acct as any).isCustodial;
      migrated = true;
    }
    if (acct.kind === "external" && acct.authMethod !== "external") {
      acct.authMethod = "external";
      migrated = true;
    }
    if (!acct.archAddress && acct.publicKeyHex && acct.publicKeyHex.length >= 64) {
      acct.archAddress = deriveArchAccountAddress(acct.publicKeyHex);
      migrated = true;
    }
    // Canonical Arch identity fix (Unisat/external derivation bug): external
    // accounts linked before the fix stored the Hub-echoed archAddress, which
    // was the BIP-341 TWEAKED taproot output key, so the wrong Arch account.
    // The canonical identity is deterministically derivable from the wallet's
    // public key, so recompute and repair. The old value is preserved in
    // legacyArchAddress (first value wins) rather than discarded. Idempotent:
    // once archAddress matches the canonical derivation this is a no-op.
    if (acct.kind === "external" && acct.publicKeyHex && acct.publicKeyHex.length >= 64) {
      const canonicalArchAddress = deriveArchAccountAddress(acct.publicKeyHex);
      if (acct.archAddress && acct.archAddress !== canonicalArchAddress) {
        if (!acct.legacyArchAddress) acct.legacyArchAddress = acct.archAddress;
        acct.archAddress = canonicalArchAddress;
        migrated = true;
      }
    }
    // Provider address records are only meaningful for external accounts,
    // and a malformed record must not be read as a verified address.
    if (acct.addresses !== undefined) {
      const kept =
        acct.kind === "external" && Array.isArray(acct.addresses)
          ? acct.addresses.filter(isAccountAddressRecord)
          : [];
      if (kept.length === 0) {
        delete acct.addresses;
        migrated = true;
      } else if (kept.length !== acct.addresses.length) {
        acct.addresses = kept;
        migrated = true;
      }
    }
  }

  for (const acct of state.accounts) {
    if (acct.kind !== "local") continue;
    if (migrateLocalAccount(acct, state.localSeeds?.[acct.id], state.network)) migrated = true;
  }

  if (migrateApiConfig(state)) migrated = true;

  if (state.openAs !== "popup" && state.openAs !== "sidepanel") {
    state.openAs = "popup";
    migrated = true;
  }

  if (!Array.isArray(state.recentRecipients)) {
    state.recentRecipients = [];
    migrated = true;
  }

  if (!Array.isArray(state.contacts)) {
    state.contacts = [];
    migrated = true;
  }

  if (typeof state.autoLockMinutes !== "number" || state.autoLockMinutes <= 0) {
    state.autoLockMinutes = 60;
    migrated = true;
  }

  if (typeof state.sentryOptIn !== "boolean") {
    state.sentryOptIn = false;
    migrated = true;
  }

  if (typeof state.debugMode !== "boolean") {
    state.debugMode = false;
    migrated = true;
  }

  // Per-origin permissions backfill: any pre-permission ConnectedSite
  // gets the safe default (full prompt-required) so existing connections
  // don't silently inherit elevated rights.
  for (const origin of Object.keys(state.connectedSites || {})) {
    const site = state.connectedSites[origin];
    if (!site.permissions) {
      site.permissions = { ...DEFAULT_SITE_PERMISSIONS };
      migrated = true;
    }
  }

  if (typeof state.schemaVersion !== "number" || state.schemaVersion < CURRENT_SCHEMA_VERSION) {
    state.schemaVersion = CURRENT_SCHEMA_VERSION;
    migrated = true;
  }

  return { state: state as StoredState, migrated };
}
