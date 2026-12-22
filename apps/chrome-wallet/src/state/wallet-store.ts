import {
  AccountAddress,
  AppState,
  DEFAULT_STATE,
  WalletAccount,
  NetworkId,
  ConnectedSite,
  RecentRecipient,
  RecipientAsset,
  Contact,
  SitePermissions,
  DEFAULT_SITE_PERMISSIONS,
  MAX_RECENT_RECIPIENTS,
  MAX_CONTACTS,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_HUB_BASE_URL,
  DEFAULT_HUB_API_KEY,
  isAllowedHubBaseUrl,
  isAllowedIndexerBaseUrl,
  isExternalAccount,
  isLocalAccount,
} from "./types";
import { deriveArchAccountAddress } from "../utils/sdk";
import { INDEXER_BASE_URL, DEFAULT_INDEXER_API_KEY } from "../utils/explorer-config";
import { applyDiagnosticsRuntime } from "../utils/log";
import { keystore, KeystoreLockedError } from "../crypto/keystore";
import { withKeystoreLock } from "../crypto/keystore-lock";
import { clearConnectedOriginsIndex, syncConnectedOriginsIndex } from "./connected-origins-index";
import { sessionManager } from "../session/SessionManager";
import { passkeyBootstrap } from "../session/bootstrap-passkey";
import { walletBootstrap } from "../session/bootstrap-wallet";
import type { IndexedDbStamper } from "@turnkey/indexed-db-stamper";
import { ensureHubSession } from "../utils/hub-session";
import { clearAllHubTokens } from "../utils/hub-session-store";
import { readOpenAsPreference, writeOpenAsPreference } from "./open-as-preference";
import { permissionsForConnect, spendingCapsOf } from "./site-permissions";
import { applyLocalKey, migrateLocalAccount } from "./local-account-keys";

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
const INSTALL_ID_KEY = "arch_wallet_install_id";
const HAS_RECOVERABLE_ACCOUNT_HINT_KEY = "arch_wallet_has_recoverable_account_hint";
/** Same kind of hint for seed wallets, whose only copy of the phrase is the keystore. */
const HAS_SEED_WALLET_HINT_KEY = "arch_wallet_has_seed_wallet_hint";

/**
 * Public hint -- "does the locked keystore contain at least one
 * Turnkey-backed (passkey / email) wallet?" Stored outside the
 * keystore in `chrome.storage.local` so the Unlock screen, which
 * sees only a sealed keystore, can decide whether to render the
 * "Recover via email" CTA.
 *
 * Why this exists: the email-OTP recovery flow only does anything
 * useful for Turnkey wallets. Linked external wallets (Xverse /
 * UniSat) have no Hub-side recovery -- their keys live in the
 * external wallet, not in our sub-org -- so showing them a "Recover
 * via email" CTA on Unlock just leads to a dead-end "no candidates
 * for this email" screen.
 *
 * Privacy: this leaks one bit ("has the user ever onboarded a
 * passkey/email wallet on this device"). That's strictly less than
 * what the install id already discloses to anything with
 * chrome.storage.local read access, so the trade-off is acceptable.
 *
 * Fail-open semantics: missing hint -> assume true (show the CTA).
 * That preserves the previous behavior for installs that predate
 * this hint, so we never accidentally strip recovery from someone
 * who actually needs it.
 */
async function writeAccountHints(state: AppState | null): Promise<void> {
  try {
    if (state === null) {
      await chrome.storage.local.remove([HAS_RECOVERABLE_ACCOUNT_HINT_KEY, HAS_SEED_WALLET_HINT_KEY]);
      return;
    }
    const hasRecoverable = state.accounts.some(
      (a) => a.kind === "turnkey",
    );
    await chrome.storage.local.set({
      [HAS_RECOVERABLE_ACCOUNT_HINT_KEY]: hasRecoverable,
      [HAS_SEED_WALLET_HINT_KEY]: state.accounts.some(isLocalAccount),
    });
  } catch {
    /* best-effort hint; never block the real keystore write on it */
  }
}

export async function hasRecoverableAccountHint(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get(HAS_RECOVERABLE_ACCOUNT_HINT_KEY);
    const value = result?.[HAS_RECOVERABLE_ACCOUNT_HINT_KEY];
    if (typeof value === "boolean") return value;
    // No hint yet (legacy install / first run) -> fail open so we
    // never accidentally hide recovery from a passkey/email user.
    return true;
  } catch {
    return true;
  }
}

/** Whether the locked keystore holds a seed wallet. Null when this install hasn't recorded it yet. */
export async function hasSeedWalletHint(): Promise<boolean | null> {
  try {
    const value = (await chrome.storage.local.get(HAS_SEED_WALLET_HINT_KEY))?.[HAS_SEED_WALLET_HINT_KEY];
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

async function getOrCreateInstallId(): Promise<string> {
  try {
    const result = await chrome.storage.local.get(INSTALL_ID_KEY);
    const existing = result?.[INSTALL_ID_KEY];
    if (typeof existing === "string" && existing.length > 0) return existing;
    const id =
      self.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Replace the install id with a fresh random one. The install id is the
 * Hub `externalUserId`; once every wallet is gone from this device the
 * old id still names a Hub user with credentials, and the Hub refuses
 * to attach a new passkey or linked wallet to that user without its
 * session (401 "Missing or malformed session bearer"). A fresh id lets
 * the next onboarding start as a new Hub user. The old wallets stay
 * reachable through email recovery, which rebinds the id.
 */
async function rotateInstallId(): Promise<void> {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
  } catch {
    // Best-effort: never block a reset or a last-wallet forget on it.
  }
  // Bearers were minted for the old id; they can never be used again.
  await clearAllHubTokens().catch(() => {});
}

/**
 * Same wallet as `existing`? Ids match, or both are Turnkey wallets
 * with the same Hub resource id, or the same sub-org and public key.
 * The last case catches rows written by older recovery builds, which
 * stored Turnkey's wallet id where the Hub resource id belongs.
 */
function isSameWallet(existing: WalletAccount, incoming: WalletAccount): boolean {
  if (existing.id === incoming.id) return true;
  if (existing.kind !== "turnkey" || incoming.kind !== "turnkey") return false;
  if (
    incoming.turnkeyResourceId &&
    existing.turnkeyResourceId === incoming.turnkeyResourceId
  ) {
    return true;
  }
  return (
    !!incoming.organizationId &&
    !!incoming.publicKeyHex &&
    existing.organizationId === incoming.organizationId &&
    existing.publicKeyHex === incoming.publicKeyHex
  );
}

/**
 * Put `account` into `state.accounts` and make it active. A row for
 * the same wallet is replaced in place (and any duplicates of it
 * dropped); otherwise the account is appended. Connected sites bound
 * to a replaced row's old id follow it to the new id. Every other
 * account, contact, site and setting is left alone. Mutates `state`.
 */
export function upsertAccountInState(
  state: AppState,
  account: WalletAccount,
  opts: { keepExistingLabel?: boolean } = {},
): AppState {
  const matches = state.accounts.filter((a) => isSameWallet(a, account));
  const first = matches[0];
  let next: WalletAccount = account;
  if (first) {
    next = {
      ...first,
      ...account,
      label: opts.keepExistingLabel && first.label ? first.label : account.label,
      createdAt: first.createdAt ?? account.createdAt,
    };
    const replacedIds = new Set(matches.map((a) => a.id));
    const at = state.accounts.indexOf(first);
    state.accounts = state.accounts.filter((a) => !matches.includes(a));
    state.accounts.splice(at, 0, next);
    for (const site of Object.values(state.connectedSites ?? {})) {
      if (site.accountId && replacedIds.has(site.accountId)) {
        site.accountId = next.id;
      }
    }
  } else {
    state.accounts.push(next);
  }
  state.activeAccountId = next.id;
  return state;
}

async function loadPlaintextState(): Promise<AppState | null> {
  const raw = (await keystore.read()) as Partial<AppState> | null;
  if (!raw) return null;
  return { ...DEFAULT_STATE, ...raw };
}

async function readUnlockedState(): Promise<{ state: AppState; migrated: boolean }> {
  const raw = (await keystore.read()) as any;
  if (!raw) throw new KeystoreLockedError();
  const { state, migrated } = migrateState(raw);
  state.locked = false;
  return { state, migrated };
}

/**
 * Apply `mutate` to the stored state and save the result, with no other
 * context (popup, side panel, approve window, service worker) writing in
 * between. Every change to the encrypted state goes through here: a state
 * read earlier must not be written back, it may be out of date by then.
 *
 * `mutate` runs under the keystore lock, so it is synchronous. It returns
 * false when it changed nothing and there is nothing to save.
 */
async function updateState(mutate: (state: AppState) => false | void): Promise<AppState> {
  return withKeystoreLock(async () => {
    const { state } = await readUnlockedState();
    if (mutate(state) !== false) await savePlaintextState(state);
    return state;
  });
}

/** Save what `migrateState` changes, starting from the state stored now. */
function persistMigration(): Promise<AppState> {
  return updateState(() => {});
}

/** Call inside `withKeystoreLock`; see `updateState`. */
async function savePlaintextState(state: AppState): Promise<void> {
  await keystore.write(state);
  // Keep the public recoverable-account hint in sync with every
  // keystore write so the Unlock screen never gets stale gating
  // information. Best-effort: hint write failures don't fail the
  // real save.
  void writeAccountHints(state);
  // Mirror connected origins into the index the service worker reads
  // while locked (see connected-origins-index.ts).
  await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
}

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
export function migrateState(stateInput: any): { state: AppState; migrated: boolean } {
  const state = { ...DEFAULT_STATE, ...stateInput };
  let migrated = false;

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
    // was the BIP-341 TWEAKED taproot output key — the wrong Arch account.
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

  return { state: state as AppState, migrated };
}

/**
 * Public-only "shell" state we return when the wallet is locked. It
 * carries just enough information for the App router to decide what UI
 * to show without needing decryption.
 */
function lockedShellState(initialized: boolean): AppState {
  return { ...DEFAULT_STATE, initialized, locked: true };
}

export const walletStore = {
  /**
   * Returns the full plaintext state when the keystore is unlocked, or
   * a locked-shell state when sealed (so the App router can decide to
   * show the Unlock screen vs Onboarding).
   */
  async getState(): Promise<AppState> {
    const openAs = await readOpenAsPreference();
    const sealed = await keystore.isSealed();
    const unlocked = await keystore.isUnlocked();
    if (!sealed) return { ...DEFAULT_STATE, openAs: openAs ?? "popup" };
    if (!unlocked) return { ...lockedShellState(true), openAs: openAs ?? "popup" };
    const raw = (await keystore.read()) as any;
    if (!raw) return { ...lockedShellState(true), openAs: openAs ?? "popup" };
    const { state, migrated } = migrateState(raw);
    state.locked = false;
    // Migrate the legacy encrypted preference only after decryption succeeds.
    // Never persist the locked shell's default over the user's choice.
    if (openAs === undefined) await writeOpenAsPreference(state.openAs);
    else state.openAs = openAs;
    if (!migrated) return state;
    return updateState((fresh) => {
      fresh.openAs = state.openAs;
    });
  },

  /** Read the install id used as the external user id at the Hub. */
  getInstallId(): Promise<string> {
    return getOrCreateInstallId();
  },

  /**
   * Overwrite the local install id. Used by the email-recovery flow:
   * on a fresh device the install id is random, but Hub APIs are keyed
   * to the externalUserId the wallet was originally bound to, so after
   * recovery we re-bind locally so future calls hit the right user.
   * Idempotent.
   */
  async setInstallId(id: string): Promise<void> {
    if (!id) return;
    try {
      await chrome.storage.local.set({ [INSTALL_ID_KEY]: id });
    } catch {
      // Best-effort; if storage is unavailable the install id helper
      // falls back to its random value -- recovery still completes but
      // the user may need to retry connectivity-bound actions.
    }
  },

  async initialize(): Promise<void> {
    // Ensure an install id exists from the very first background boot
    // so per-install scoping is always available downstream.
    await getOrCreateInstallId();
  },

  /**
   * Initial seal during onboarding. Encrypts the provided account into a
   * fresh keystore using the user's password. Returns the unlocked state.
   */
  async completeOnboarding(
    password: string,
    account: WalletAccount,
    network: NetworkId = DEFAULT_STATE.network,
    opts?: { localMnemonic?: string },
  ): Promise<AppState> {
    const initial: AppState = {
      ...DEFAULT_STATE,
      network,
      initialized: true,
      locked: false,
      accounts: [account],
      activeAccountId: account.id,
      ...(opts?.localMnemonic
        ? { localSeeds: { [account.id]: opts.localMnemonic } }
        : {}),
    };
    await withKeystoreLock(async () => {
      await keystore.seal(password, initial);
      void writeAccountHints(initial);
      await clearConnectedOriginsIndex();
    });
    return initial;
  },

  /**
   * Migrate a legacy (unencrypted) state blob by sealing it under a
   * fresh password. Used when the user upgrades from a pre-keystore
   * build and is prompted to set a password.
   */
  async sealLegacyState(password: string, legacyState: unknown): Promise<AppState> {
    const { state } = migrateState(legacyState);
    state.locked = false;
    await withKeystoreLock(async () => {
      await keystore.seal(password, state);
      void writeAccountHints(state);
      await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
    });
    return state;
  },

  async addAccount(
    account: WalletAccount,
    opts?: { localMnemonic?: string },
  ): Promise<void> {
    // Always promote the freshly-added account to active. Sole caller today
    // is the Add Wallet flow (Onboarding addMode), where landing the user
    // on the wallet they just created is the unambiguous expectation. The
    // previous "only set when empty" semantics meant the active selection
    // silently stayed on the previous wallet after every add -- confusing
    // and easy to miss because the list scrolls past the just-created row.
    //
    // Adding a wallet that's already here (same id, or the same Turnkey
    // wallet) replaces that row instead of pushing a duplicate; with a
    // duplicate, forgetting one copy removed both.
    await updateState((state) => {
      upsertAccountInState(state, account);
      if (opts?.localMnemonic) {
        state.localSeeds = {
          ...(state.localSeeds ?? {}),
          [account.id]: opts.localMnemonic,
        };
      }
    });
  },

  /**
   * The recovery phrase of a `kind === "local"` account, for showing to
   * the user. Needs the password again: an unlocked wallet left open
   * must not be enough to read it. Throws WrongPasswordError.
   */
  async getLocalSeed(accountId: string, password: string): Promise<string | null> {
    const state = (await keystore.readWithPassword(password)) as Partial<AppState>;
    return state.localSeeds?.[accountId] ?? null;
  },

  /**
   * Finish email recovery on a device whose keystore is unlocked: put
   * the recovered wallet back into the existing state (replacing the
   * row for the same wallet, else adding it) and make it active. The
   * password, network, other wallets, contacts, connected sites and
   * Hub settings are kept. `completeOnboarding` is only for a device
   * with no keystore to keep.
   */
  async recoverAccount(account: WalletAccount): Promise<AppState> {
    let previousActive: string | null = null;
    const state = await updateState((state) => {
      previousActive = state.activeAccountId;
      upsertAccountInState(state, account, { keepExistingLabel: true });
    });
    if (previousActive !== state.activeAccountId) {
      // Same rule as setActiveAccount: never stamp for the wrong wallet.
      await sessionManager.close().catch(() => {});
    }
    return state;
  },

  async setActiveAccount(accountId: string): Promise<void> {
    if ((await this.requireUnlockedState()).activeAccountId !== accountId) {
      // Switching accounts means the next sign needs a session bound
      // to the new sub-org. Drop the current one eagerly so we
      // never accidentally stamp on behalf of the wrong wallet.
      await sessionManager.close();
    }
    await updateState((state) => {
      // Another window may have removed this account since the click.
      if (!state.accounts.some((a) => a.id === accountId)) return false;
      state.activeAccountId = accountId;
    });
  },

  /**
   * Remove an account from local state.
   *
   * This is a *local-only* operation: the corresponding sub-org on
   * Turnkey + the resource row in the Hub's `turnkey_resources`
   * table both stay put. We don't have the credentials to delete
   * them, and even if we did we wouldn't want to destroy a wallet
   * the user may later recover via email/passkey re-enrollment.
   * What this removes is the wallet's *presence* on this device.
   *
   * Use cases:
   *   - A legacy custodial wallet that got migrated to
   *     authMethod="email" with no recoveryEmail: irrecoverable from
   *     here, so the user wants to stop seeing it.
   *   - A wallet whose email was rotated outside the app, leaving
   *     the local record bound to an unreachable mailbox.
   *   - Generic "I no longer want this account on this device".
   *
   * Active-account rebinding:
   *   - If the forgotten account was active, promote the first
   *     remaining account, or clear activeAccountId if none remain.
   *   - Close the Turnkey session unconditionally so the *next*
   *     sign starts from a clean slate -- avoids stamping on behalf
   *     of a now-removed account.
   */
  async forgetAccount(accountId: string): Promise<void> {
    const outcome = await withKeystoreLock(async () => {
      const { state } = await readUnlockedState();
      const before = state.accounts.length;
      state.accounts = state.accounts.filter((a) => a.id !== accountId);
      if (state.accounts.length === before) return "unchanged";
      if (state.activeAccountId === accountId) {
        state.activeAccountId = state.accounts[0]?.id ?? null;
      }
      if (state.localSeeds && accountId in state.localSeeds) {
        delete state.localSeeds[accountId];
      }
      if (state.accounts.length > 0) {
        await savePlaintextState(state);
        return "removed";
      }
      // Last-wallet removal is an emergency escape hatch. Do not
      // re-encrypt/write an empty keystore here: if the crypto write
      // path or session key is wedged, the user would stay trapped on
      // the email gate. Wiping local wallet state is exactly what
      // "forget this wallet on this device" means when no accounts
      // remain, and it routes the next app boot to Onboarding.
      await keystore.wipe();
      void writeAccountHints(null);
      await clearConnectedOriginsIndex();
      return "wiped";
    });
    if (outcome === "unchanged") return;
    if (outcome === "wiped") {
      // The old install id still names a Hub user with credentials;
      // keeping it would make the next onboarding fail with a 401.
      await rotateInstallId();
      void sessionManager.close().catch(() => {});
      return;
    }

    // Any in-flight session is now stale. Start cleanup after the
    // account removal is already durable so IndexedDB cleanup can
    // never block the user's escape hatch. `SessionManager.close()`
    // clears its in-memory active-session fields before its first
    // await, so callers stop seeing the removed account immediately
    // even though IndexedDB deletion finishes best-effort later.
    void sessionManager.close().catch(() => {});
  },

  async updateAccount(accountId: string, patch: Partial<WalletAccount>): Promise<void> {
    await updateState((state) => {
      const account = state.accounts.find((a) => a.id === accountId);
      if (!account) return false;
      Object.assign(account, patch);
      if (patch.id && state.activeAccountId === accountId) {
        state.activeAccountId = patch.id;
      }
    });
  },

  async getActiveAccount(): Promise<WalletAccount | null> {
    try {
      const state = await this.requireUnlockedState();
      if (!state.activeAccountId) return null;
      return state.accounts.find((a) => a.id === state.activeAccountId) ?? null;
    } catch {
      return null;
    }
  },

  /**
   * Resolve the account a specific origin should see. Falls back to the
   * globally active account when an origin has no pinned selection.
   */
  async getAccountForOrigin(origin: string): Promise<WalletAccount | null> {
    try {
      const state = await this.requireUnlockedState();
      const site = state.connectedSites[origin];
      const id = site?.accountId || state.activeAccountId;
      if (!id) return null;
      // Match against the internal WalletAccount.id first. Fall back to
      // btcAddress to recover older `connectedSites` entries written by
      // pre-fix builds that mistakenly stored the btcAddress in the
      // `accountId` slot -- without this fallback, every page refresh
      // on those origins would re-prompt the connect popup. When we
      // find the account that way, rewrite the entry so subsequent
      // lookups go through the fast path and forget this ever happened.
      const byId = state.accounts.find((a) => a.id === id);
      if (byId) return byId;
      const byBtc = state.accounts.find((a) => a.btcAddress === id);
      if (byBtc && site && site.accountId !== byBtc.id) {
        updateState((fresh) => {
          const stored = fresh.connectedSites[origin];
          if (stored?.accountId !== id) return false;
          stored.accountId = byBtc.id;
        }).catch(() => {
          /* migration is best-effort; the in-memory match still works */
        });
      }
      return byBtc ?? null;
    } catch {
      return null;
    }
  },

  async setNetwork(network: NetworkId): Promise<void> {
    await updateState((state) => {
      state.network = network;
      for (const account of state.accounts) applyLocalKey(account, network);
    });
  },

  /**
   * Switch a seed account between its standard address and the one older
   * builds showed on this network (see local-account-keys.ts), so funds
   * received there can be sent out.
   */
  async setViewLegacyLocalKey(accountId: string, view: boolean): Promise<void> {
    await updateState((state) => {
      const account = state.accounts.find((a) => a.id === accountId);
      if (!account?.legacyLocalKey) return false;
      account.viewLegacyLocalKey = view;
      applyLocalKey(account, state.network);
    });
  },

  async setAutoLockMinutes(minutes: number): Promise<void> {
    await updateState((state) => {
      state.autoLockMinutes = Math.max(1, Math.round(minutes));
    });
  },

  async setSentryOptIn(enabled: boolean): Promise<void> {
    const state = await updateState((state) => {
      state.sentryOptIn = enabled;
    });
    // Take effect immediately in this realm. Other realms (popup vs.
    // background SW) pick this up via their own storage-onChanged
    // listener calling applyDiagnosticsRuntime with the fresh state.
    applyDiagnosticsRuntime({
      debugMode: !!state.debugMode,
      sentryOptIn: enabled,
    });
  },

  async setDebugMode(enabled: boolean): Promise<void> {
    const state = await updateState((state) => {
      state.debugMode = enabled;
    });
    applyDiagnosticsRuntime({
      debugMode: enabled,
      sentryOptIn: !!state.sentryOptIn,
    });
  },

  async lock(): Promise<void> {
    // The keystore key goes first, and nothing waits for anything else:
    // session cleanup that is slow, hangs or fails must not leave the
    // wallet unlocked. `keystore.lock()` and `sessionManager.close()`
    // drop their in-memory copies before their first await.
    //
    // The session goes too, since it isn't covered by the keystore key:
    // with its IndexedDB blob a stolen device could still stamp
    // activities for the remaining server-side expiration window. So do
    // cached Hub session tokens, so a re-unlock mints new ones.
    await Promise.allSettled([keystore.lock(), sessionManager.close(), clearAllHubTokens()]);
  },

  async unlock(password: string): Promise<AppState> {
    const raw = await keystore.unlock(password);
    const { state, migrated } = migrateState(raw);
    state.locked = false;
    if (migrated) return persistMigration();
    // Builds the index and the hints for installs that predate them.
    void writeAccountHints(state);
    await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
    return state;
  },

  /**
   * Return the session TTL the next `openSession*` call should use.
   * Tied to the user's auto-lock setting (minutes -> seconds), which
   * gives us "the session lives exactly as long as the wallet would
   * stay unlocked anyway." If the user explicitly disabled
   * auto-lock (autoLockMinutes <= 0), we still cap at the
   * MAX_SESSION_TTL_SECONDS hard ceiling via SessionManager.
   */
  sessionTtlSecondsFromState(state: AppState): number {
    const mins = Number.isFinite(state.autoLockMinutes)
      ? Math.max(1, Math.floor(state.autoLockMinutes))
      : 60;
    return mins * 60;
  },

  /**
   * Open a Turnkey IndexedDB session for the active account using
   * the user's existing passkey. Triggers exactly one WebAuthn
   * prompt; subsequent signs within the session window are silent.
   *
   * Resolves with no return value; the session lives in the
   * shared `sessionManager`, and `signerForAccount(...)` picks it
   * up from there.
   */
  async openPasskeySession(): Promise<void> {
    const state = await this.requireUnlockedState();
    const account = state.activeAccountId
      ? state.accounts.find((a) => a.id === state.activeAccountId)
      : null;
    if (!account) throw new Error("No active account to open a session for");
    await this.openPasskeySessionForAccount(account);
  },

  /**
   * Same as `openPasskeySession`, but for an explicitly-named account
   * instead of the currently-active one. The Approve popup needs this:
   * a dapp may have been granted access to account X while the user
   * has since switched the dashboard's active account to Y. Re-opening
   * the session for Y when the dapp wants to sign with X would produce
   * a `SessionLockedError` on the next sign attempt.
   */
  async openPasskeySessionForAccount(account: WalletAccount): Promise<void> {
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "passkey") {
      throw new Error(
        `openPasskeySessionForAccount called for a ${account.authMethod} wallet; use openEmailSession instead`,
      );
    }
    const state = await this.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: this.sessionTtlSecondsFromState(state),
      bootstrap: passkeyBootstrap,
    });
    // Phase 2a: opportunistically mint a Hub session token reusing the
    // session we just opened. Fire-and-forget + fail-soft: never blocks
    // or breaks unlock (see utils/hub-session.ts).
    void ensureHubSession(account, state.network);
  },

  /**
   * Open a Turnkey IndexedDB signing session for a wallet-authenticated
   * (SIWE / SIWS) account by stamping one STAMP_LOGIN activity with the
   * user's Ethereum or Solana wallet.
   */
  async openWalletSessionForAccount(account: WalletAccount): Promise<void> {
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "wallet") {
      throw new Error(
        `openWalletSessionForAccount called for a ${account.authMethod} wallet`,
      );
    }
    const state = await this.requireUnlockedState();
    await sessionManager.open({
      account,
      ttlSeconds: this.sessionTtlSecondsFromState(state),
      bootstrap: walletBootstrap,
    });
    void ensureHubSession(account, state.network);
  },

  /**
   * Session length the next OTP_LOGIN_V2 should request. Matches the
   * auto-lock window `openEmailSession` adopts the key for.
   */
  async emailSessionTtlSeconds(): Promise<number> {
    const state = await this.requireUnlockedState();
    return this.sessionTtlSecondsFromState(state);
  },

  /**
   * Open a Turnkey IndexedDB session for the active account. The
   * stamper's public key was already registered by OTP_LOGIN_V2;
   * this does not decrypt a credential bundle or stamp STAMP_LOGIN.
   */
  async openEmailSession(args: { stamper: IndexedDbStamper }): Promise<void> {
    const state = await this.requireUnlockedState();
    const account = state.activeAccountId
      ? state.accounts.find((a) => a.id === state.activeAccountId)
      : null;
    if (!account) throw new Error("No active account to open a session for");
    if (isExternalAccount(account)) {
      throw new Error("External wallets sign in their source wallet; no Turnkey session is available");
    }
    if (account.authMethod !== "email") {
      throw new Error(
        `openEmailSession called for a ${account.authMethod} wallet; use openPasskeySession instead`,
      );
    }
    await sessionManager.adoptRegisteredStamper({
      account,
      ttlSeconds: this.sessionTtlSecondsFromState(state),
      stamper: args.stamper,
    });
    // Phase 2a: see openPasskeySessionForAccount.
    void ensureHubSession(account, state.network);
  },

  /**
   * Read-only view: does the active account currently have a live
   * session? UI uses this to decide whether the next sign will be
   * silent or will trigger a re-auth (passkey prompt / OTP).
   */
  async hasActiveSession(): Promise<boolean> {
    try {
      const state = await this.requireUnlockedState();
      if (!state.activeAccountId) return false;
      return sessionManager.getClient(state.activeAccountId) !== null;
    } catch {
      return false;
    }
  },

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    await keystore.changePassword(oldPassword, newPassword);
  },

  /**
   * Record an approved connect. Without explicit `site.permissions`,
   * keeps what's stored for the origin (or the caps it had before it
   * disconnected itself) so re-connecting can't reset a spending cap.
   */
  async connectSite(origin: string, site: ConnectedSite): Promise<void> {
    await updateState((state) => {
      const permissions = permissionsForConnect({
        supplied: site.permissions,
        existing: state.connectedSites[origin],
        retainedCaps: state.disconnectedSiteCaps?.[origin],
      });
      state.connectedSites[origin] = { ...site, permissions };
      if (state.disconnectedSiteCaps) delete state.disconnectedSiteCaps[origin];
    });
  },

  async setSitePermissions(origin: string, permissions: Partial<SitePermissions>): Promise<void> {
    await updateState((state) => {
      const site = state.connectedSites[origin];
      if (!site) return false;
      site.permissions = { ...DEFAULT_SITE_PERMISSIONS, ...site.permissions, ...permissions };
    });
  },

  /**
   * Remove a connected site. `retainSpendingCaps` (the dapp's own
   * DISCONNECT) keeps its daily caps for the next connect; the user
   * removing the site in Settings forgets them.
   */
  async disconnectSite(
    origin: string,
    opts: { retainSpendingCaps?: boolean } = {},
  ): Promise<void> {
    await updateState((state) => {
      const caps = opts.retainSpendingCaps
        ? spendingCapsOf(state.connectedSites[origin])
        : undefined;
      delete state.connectedSites[origin];
      if (caps) {
        state.disconnectedSiteCaps = { ...state.disconnectedSiteCaps, [origin]: caps };
      } else if (!opts.retainSpendingCaps && state.disconnectedSiteCaps) {
        delete state.disconnectedSiteCaps[origin];
      }
    });
  },

  async isSiteConnected(origin: string): Promise<boolean> {
    try {
      const state = await this.requireUnlockedState();
      return origin in state.connectedSites;
    } catch {
      return false;
    }
  },

  async getSitePermissions(origin: string): Promise<SitePermissions | null> {
    try {
      const state = await this.requireUnlockedState();
      const site = state.connectedSites[origin];
      if (!site) return null;
      return site.permissions ?? { ...DEFAULT_SITE_PERMISSIONS };
    } catch {
      return null;
    }
  },

  async setHubConfig(hubBaseUrl: string, hubApiKey: string): Promise<void> {
    if (!isAllowedHubBaseUrl(hubBaseUrl)) {
      // Fail closed in the store, not just the UI. Anything that
      // reaches `setHubConfig` directly (e.g. a future deep-link or
      // background-message-driven write path) must also be gated.
      throw new Error(
        "Refusing to save Hub URL: host not in allowlist. Use the default hub.arch.network or a vetted *.arch.network host.",
      );
    }
    await updateState((state) => {
      state.hubBaseUrl = hubBaseUrl;
      state.hubApiKey = hubApiKey;
    });
  },

  async setIndexerConfig(indexerBaseUrl: string, indexerApiKey: string): Promise<void> {
    if (!isAllowedIndexerBaseUrl(indexerBaseUrl)) {
      // Fail closed in the store, not just the UI. Anything that
      // reaches `setIndexerConfig` directly must also be gated.
      throw new Error(
        "Refusing to save Indexer URL: host not in allowlist. Use the default explorer.arch.network or a vetted *.arch.network host.",
      );
    }
    await updateState((state) => {
      state.indexerBaseUrl = indexerBaseUrl;
      state.indexerApiKey = indexerApiKey;
    });
  },

  async setOpenAs(mode: "popup" | "sidepanel"): Promise<void> {
    await writeOpenAsPreference(mode);
  },

  /**
   * Record a send recipient. Deduplicates by (address, asset, network, mint?)
   * so the same address used multiple times bubbles to the top with an
   * incremented useCount instead of accumulating duplicates.
   */
  async addRecentRecipient(entry: {
    address: string;
    asset: RecipientAsset;
    network: NetworkId;
    mint?: string;
    label?: string;
  }): Promise<void> {
    await updateState((state) => {
      if (!Array.isArray(state.recentRecipients)) state.recentRecipients = [];

      const now = Date.now();
      const trimmedAddress = entry.address?.trim();
      if (!trimmedAddress) return false;

      const isSameEntry = (r: RecentRecipient): boolean =>
        r.address === trimmedAddress
        && r.asset === entry.asset
        && r.network === entry.network
        && (r.mint || "") === (entry.mint || "");

      const existing = state.recentRecipients.find(isSameEntry);
      const next: RecentRecipient = existing
        ? {
            ...existing,
            lastUsedAt: now,
            useCount: existing.useCount + 1,
            label: entry.label ?? existing.label,
          }
        : {
            address: trimmedAddress,
            asset: entry.asset,
            network: entry.network,
            mint: entry.mint,
            label: entry.label,
            lastUsedAt: now,
            useCount: 1,
          };

      const others = state.recentRecipients.filter((r) => !isSameEntry(r));
      state.recentRecipients = [next, ...others].slice(0, MAX_RECENT_RECIPIENTS);
    });
  },

  async removeRecentRecipient(entry: {
    address: string;
    asset: RecipientAsset;
    network: NetworkId;
    mint?: string;
  }): Promise<void> {
    await updateState((state) => {
      if (!Array.isArray(state.recentRecipients)) return false;
      state.recentRecipients = state.recentRecipients.filter(
        (r) => !(
          r.address === entry.address
          && r.asset === entry.asset
          && r.network === entry.network
          && (r.mint || "") === (entry.mint || "")
        ),
      );
    });
  },

  async clearRecentRecipients(): Promise<void> {
    await updateState((state) => {
      state.recentRecipients = [];
    });
  },

  // Persistent contacts (Phase 2.6)
  async upsertContact(entry: Omit<Contact, "createdAt" | "updatedAt"> & { createdAt?: number }): Promise<void> {
    await updateState((state) => {
      if (!Array.isArray(state.contacts)) state.contacts = [];
      const now = Date.now();
      const idx = state.contacts.findIndex(
        (c) => c.address === entry.address && c.network === entry.network && (c.mint || "") === (entry.mint || ""),
      );
      if (idx >= 0) {
        state.contacts[idx] = {
          ...state.contacts[idx],
          ...entry,
          updatedAt: now,
        };
      } else {
        state.contacts.unshift({
          ...entry,
          createdAt: entry.createdAt ?? now,
          updatedAt: now,
        });
        state.contacts = state.contacts.slice(0, MAX_CONTACTS);
      }
    });
  },

  async removeContact(entry: { address: string; network: NetworkId; mint?: string }): Promise<void> {
    await updateState((state) => {
      if (!Array.isArray(state.contacts)) return false;
      state.contacts = state.contacts.filter(
        (c) => !(c.address === entry.address && c.network === entry.network && (c.mint || "") === (entry.mint || "")),
      );
    });
  },

  async reset(): Promise<void> {
    await withKeystoreLock(async () => {
      await keystore.wipe();
      void writeAccountHints(null);
      await clearConnectedOriginsIndex();
    });
    // Start the next onboarding as a new Hub user. See rotateInstallId.
    await rotateInstallId();
  },

  /**
   * Internal helper that throws if the keystore is locked. Public-facing
   * methods catch the throw and return null/empty values, so callers
   * don't need to special-case the locked state.
   */
  async requireUnlockedState(): Promise<AppState> {
    const { state, migrated } = await readUnlockedState();
    return migrated ? persistMigration() : state;
  },
};
