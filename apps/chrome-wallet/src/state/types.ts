import { INDEXER_BASE_URL } from "../utils/explorer-config";
import type { SpendLedger } from "./spend-ledger";

export type NetworkId = "testnet4" | "mainnet";
export type OpenAsMode = "popup" | "sidepanel";
export type RecipientAsset = "btc" | "arch" | "apl";

/**
 * Bumped whenever the persisted state shape changes in a way that
 * requires a migration. The migration logic in wallet-store.ts checks
 * this and rewrites legacy blobs forward.
 *
 * v3 -> v4: `WalletAccount.isCustodial` replaced with
 * `WalletAccount.authMethod`. Existing accounts:
 *   - isCustodial === true  -> authMethod = "email"  (was parent-org
 *     custodial; functionally unsupported after the IndexedDB-session
 *     migration but kept readable so the UI can surface a "this
 *     wallet type is no longer supported; please re-create" notice)
 *   - isCustodial === false -> authMethod = "passkey"
 *
 * v4 -> v5: accounts gain `kind`. Existing accounts are Turnkey-backed;
 * newly linked Xverse/UniSat accounts use `kind="external"`.
 *
 * v5 -> v6: seed accounts gain `localKeys` (one key per network) and
 * `legacyLocalKey`. See local-account-keys.ts.
 */
export const CURRENT_SCHEMA_VERSION = 6;

/**
 * How a wallet authenticates to Turnkey. Both methods produce the
 * same IndexedDB-stored session credential at unlock time; what
 * differs is the *bootstrap*: a passkey wallet stamps the initial
 * session-key-registration activity with WebAuthn, an email wallet
 * stamps it with a short-lived recovery API key minted via OTP_AUTH.
 *
 * "custodial" wallets (parent-org, Hub-signed) are not a value here;
 * that wallet class was removed in the move to "fully user-controlled"
 * sub-org wallets per Turnkey's embedded-wallet production checklist.
 */
export type WalletAuthMethod = "passkey" | "email" | "wallet" | "seed" | "external" | "watch";
/**
 * `watch` accounts are read-only address imports for cold-storage
 * monitoring. The wallet stores the taproot address (and derives the
 * Arch identity from its x-only public key) but never holds or
 * requests a signing capability for it. Every signing chokepoint
 * refuses to operate on watch accounts and the Send / Approve /
 * Swap surfaces hide their action buttons.
 *
 * `local` accounts hold a BIP-39 mnemonic inside the encrypted
 * `StoredState` (`localSeeds[accountId]`) and sign locally without
 * Turnkey or an external wallet.
 */
export type WalletAccountKind = "turnkey" | "local" | "external" | "watch";
/**
 * External Bitcoin wallets the extension can link.
 *
 * Magic Eden was previously in this union but is no longer supported:
 * the Magic Eden wallet has been discontinued, so any `externalProvider
 * === "magiceden"` rows in stored state are migrated out by
 * `migrateState` (see `wallet-migrations.ts`). Anywhere downstream of that
 * migration can safely assume only the values below appear at runtime.
 */
export type ExternalWalletProvider = "xverse" | "unisat" | "phantom";

/** What a linked Bitcoin address is used for. Xverse separates them; UniSat exposes one. */
export type AddressPurpose = "payment" | "ordinals";
export type BtcAddressType = "p2tr" | "p2wpkh" | "p2sh" | "p2pkh" | "unknown";

/**
 * A Bitcoin address an external wallet returned for a linked account,
 * stored exactly as returned. Never re-encode these for another
 * network: a rewritten prefix is not proof the provider controls (or
 * tracks) that address there.
 */
export interface AccountAddress {
  address: string;
  publicKeyHex?: string;
  /** One record per address; an address serving several purposes lists all of them. */
  purposes: AddressPurpose[];
  network: NetworkId;
  addressType: BtcAddressType;
  /**
   * True only when the provider itself reported the exact chain at
   * link time (UniSat `getChain`, Xverse `wallet_getNetwork`). False
   * means the network was requested but not independently confirmed.
   */
  chainVerified: boolean;
}

/**
 * A recipient address the user has previously sent to. Surfaced on the Send
 * form as a "Recent" picker so common addresses don't need to be re-pasted.
 *
 * Scoped by (asset, network[, mint for APL]) so we only show relevant
 * addresses for the current send (Bitcoin testnet != Bitcoin mainnet, USDC mint
 * != generic APL transfers).
 */
export interface RecentRecipient {
  address: string;
  asset: RecipientAsset;
  network: NetworkId;
  /** Optional human-readable label (currently unused; reserved for future "Save as contact") */
  label?: string;
  /** For APL transfers we also remember which mint was used. */
  mint?: string;
  lastUsedAt: number;
  useCount: number;
}

/**
 * A persistent labeled contact. Distinct from RecentRecipient in that
 * it's user-curated and survives recents pruning.
 */
export interface Contact {
  address: string;
  label: string;
  network: NetworkId;
  asset?: RecipientAsset;
  mint?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

/** The Taproot key a seed-phrase account uses on one network. */
export interface LocalAccountKey {
  btcAddress: string;
  publicKeyHex: string;
  archAddress: string;
}

/** A key older builds showed on `network` although it belongs to the other network's path. */
export interface LegacyLocalKey extends LocalAccountKey {
  network: NetworkId;
}

export interface WalletAccount {
  id: string;
  label: string;
  btcAddress: string;
  publicKeyHex: string;
  archAddress?: string;
  /** Turnkey accounts can sign in-wallet; external accounts delegate to their source wallet. */
  kind: WalletAccountKind;
  turnkeyResourceId: string;
  organizationId: string;
  /** How this wallet bootstraps a Turnkey IndexedDB session. */
  authMethod: WalletAuthMethod;
  externalProvider?: ExternalWalletProvider;
  linkedWalletId?: string;
  verificationScheme?: string;
  /**
   * External accounts only: every address the provider returned, by
   * purpose and network. `btcAddress` stays the Taproot identity address
   * (Arch identity + Arch signing). Accounts linked before this field
   * existed have none; see `resolveAccountAddresses`.
   */
  addresses?: AccountAddress[];
  /** Seed accounts only: the standard BIP-86 key for each network. */
  localKeys?: Record<NetworkId, LocalAccountKey>;
  /** Seed accounts only: where builds up to 0.10.3 told the user to receive on the other network. */
  legacyLocalKey?: LegacyLocalKey;
  /** Seed accounts only: use `legacyLocalKey` on its network, to move funds out of it. */
  viewLegacyLocalKey?: boolean;
  /**
   * Previous (wrong) Arch address preserved when the canonical-identity
   * migration rewrote `archAddress`. External wallets linked before the
   * Unisat derivation fix stored the BIP-341 TWEAKED taproot output key
   * instead of the untweaked internal key. Kept for support/recovery UX;
   * never used for signing or display.
   */
  legacyArchAddress?: string;
  /** WebAuthn credential id registered with Turnkey for this passkey wallet. */
  passkeyCredentialId?: string;
  /** External wallet chain for `authMethod === "wallet"` (SIWE / SIWS). */
  authWalletChain?: "ethereum" | "solana";
  /** External wallet address (0x... or Solana base58) for `authMethod === "wallet"`. */
  authWalletAddress?: string;
  /** External wallet public key hex (secp256k1 or ed25519) for `authMethod === "wallet"`. */
  authWalletPublicKey?: string;
  /** Email captured at sign-up for recovery; never sent to dapps. */
  recoveryEmail?: string;
  /**
   * Set on an `authMethod === "email"` wallet whose signing session is
   * opened by a Google sign-in instead of an emailed code. The wallet is
   * otherwise the same kind: same sub-org shape, session and signer, and
   * an emailed code still recovers it.
   */
  signInProvider?: "google";
  /**
   * The Hub user that owns this wallet, when it isn't the install's.
   * Google sign-in makes (or finds) its own user; see `hubUserIdForAccount`.
   */
  hubUserId?: string;
  /**
   * Deprecated legacy flag from an abandoned backup flow.
   * Recovery is now modeled as email OTP re-bootstrap or passkey
   * re-enrollment.
   */
  seedBackedUp?: boolean;
  createdAt: number;
}

export function isExternalAccount(account: WalletAccount | null | undefined): account is WalletAccount & {
  kind: "external";
  externalProvider: ExternalWalletProvider;
} {
  return account?.kind === "external";
}

export function isTurnkeyAccount(account: WalletAccount | null | undefined): account is WalletAccount & {
  kind: "turnkey";
} {
  return account?.kind === "turnkey";
}

/** Whether a Google sign-in, not an emailed code, opens this wallet's signing session. */
export function isGoogleAccount(account: WalletAccount | null | undefined): boolean {
  return account?.kind === "turnkey" && account.signInProvider === "google";
}

export function isLocalAccount(account: WalletAccount | null | undefined): account is WalletAccount & {
  kind: "local";
} {
  return account?.kind === "local";
}

/**
 * Watch-only accounts have no signing key material. Every signing
 * path (`signerForAccount`, `ensureSigningSessionForAccount`) throws
 * for them; the Send / Approve / Swap UIs hide action buttons.
 */
export function isWatchAccount(account: WalletAccount | null | undefined): account is WalletAccount & {
  kind: "watch";
} {
  return account?.kind === "watch";
}

/**
 * Per-origin permission set. Default = prompt for everything; users
 * can opt into auto-approvals from the Approve modal or Settings.
 */
export interface SitePermissions {
  /** Allow non-money calls (getAccount, getBalance) without prompt. */
  readState: boolean;
  /** Auto-approve message signing (still asks for fresh user gesture). */
  signMessage: boolean;
  /**
   * Auto-approve raw Arch transaction-message-hash signing. Optional
   * so legacy stored permissions (before this field existed) read as
   * undefined and fall through to "prompt". Same UI-hint-only posture
   * as the other auto-approve flags today.
   */
  signArchMessageHash?: boolean;
  /** Auto-approve transfer/token-transfer. */
  sendTransfer: boolean;
  /** Auto-approve PSBT signing. */
  signPsbt: boolean;
  /**
   * Optional daily ARCH spending cap, in lamports. The service worker
   * enforces both caps (spend-policy.ts) and asks for the password to
   * change them.
   */
  spendingLimitSatsPerDay?: number;
  /** Optional daily Bitcoin spending cap, in sats. */
  btcSpendingLimitSatsPerDay?: number;
}

export type SiteSpendingCaps = Pick<SitePermissions, "spendingLimitSatsPerDay" | "btcSpendingLimitSatsPerDay">;

/** The permissions that can be changed without the password. */
export type SiteCapabilities = Omit<SitePermissions, keyof SiteSpendingCaps>;

export const DEFAULT_SITE_PERMISSIONS: SitePermissions = {
  readState: true,
  signMessage: false,
  signArchMessageHash: false,
  sendTransfer: false,
  signPsbt: false,
};

export interface AppState {
  /** Persisted schema version. Used by migrations. */
  schemaVersion: number;
  initialized: boolean;
  locked: boolean;
  network: NetworkId;
  activeAccountId: string | null;
  accounts: WalletAccount[];
  /** Only in `StoredState`: a state with recovery phrases can't be passed off as this one. */
  localSeeds?: never;
  /** Only in `StoredState`. */
  spendLedger?: never;
  connectedSites: Record<string, ConnectedSite>;
  /**
   * Daily spending caps of sites that were disconnected, restored when
   * they connect again so a disconnect can't reset a cap.
   */
  disconnectedSiteCaps?: Record<string, SiteSpendingCaps>;

  // Wallet Hub API (Turnkey + signing-requests + custodial BTC send)
  hubBaseUrl: string;
  hubApiKey: string;

  // Arch Explorer Indexer API (reads + faucet + BTC + Arch RPC compat)
  indexerBaseUrl: string;
  indexerApiKey: string;

  // How the toolbar icon opens the wallet UI.
  openAs: OpenAsMode;

  // Most-recently-sent-to addresses. Capped to MAX_RECENT_RECIPIENTS entries
  // and stored MRU-first.
  recentRecipients: RecentRecipient[];

  // Persistent labeled contacts.
  contacts: Contact[];

  /** Idle minutes before the wallet auto-locks. Default 60. Signing sessions last as long. */
  autoLockMinutes: number;

  /** Opt-in error reporting (Sentry). Off by default. */
  sentryOptIn: boolean;
  /** Toggles verbose console + Settings -> Diagnostics view. */
  debugMode: boolean;
}

/**
 * What the keystore encrypts: the state plus the BIP-39 mnemonics of
 * `kind === "local"` accounts, keyed by `WalletAccount.id`, and what each
 * site has spent recently. Only the service worker (`wallet-vault.ts`)
 * handles this type.
 */
export type StoredState = Omit<AppState, "localSeeds" | "spendLedger"> & {
  localSeeds?: Record<string, string>;
  spendLedger?: SpendLedger;
};

export interface ConnectedSite {
  origin: string;
  name?: string;
  iconUrl?: string;
  connectedAt: number;
  accountId: string;
  permissions?: SitePermissions;
}

export const DEFAULT_HUB_BASE_URL =
  ((globalThis as any).__ARCH_WALLET_DEFAULT_HUB_BASE_URL as string | undefined) ||
  "https://hub.arch.network";

/**
 * Pinned Hub-host allowlist.
 *
 * Background: `setHubConfig` previously accepted any URL the user
 * typed in Settings. A phished user could be socially engineered
 * into pasting a look-alike Hub host that proxies the real Hub but
 * captures wallet-link challenges, signing-request payloads, and
 * (post-session-token rollout) per-user bearer tokens. The Hub URL
 * is high-leverage because every signing path round-trips through
 * it.
 *
 * Allowlist is intentionally tight. Adding a new production Hub
 * host is a code change, not a Settings change.
 *
 * What's allowed:
 *   1. The exact build-time default's host (today `hub.arch.network`).
 *   2. Any `*.arch.network` subdomain (staging / canary / preview).
 *   3. Localhost / loopback (dev). Mirrors the SDK's `validateBaseUrl`
 *      so the extension and SDK agree on what counts as "dev".
 */
const HUB_DEV_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

export function isAllowedHubBaseUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (HUB_DEV_HOSTS.has(host)) return true;
  try {
    const defaultHost = new URL(DEFAULT_HUB_BASE_URL).hostname.toLowerCase();
    if (host === defaultHost) return true;
  } catch {
    /* DEFAULT_HUB_BASE_URL is a static constant; this catch only
       defends against a future refactor where it could become
       user-supplied. */
  }
  if (host === "arch.network" || host.endsWith(".arch.network")) return true;
  return false;
}

/**
 * Pinned Indexer-host allowlist.
 *
 * Analogous to `isAllowedHubBaseUrl`: validates direct-indexer URLs
 * to ensure requests are only sent to the build-time default,
 * vetted *.arch.network hosts, or local loopback development endpoints.
 */
export function isAllowedIndexerBaseUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (HUB_DEV_HOSTS.has(host)) return true;
  try {
    const defaultHost = new URL(INDEXER_BASE_URL).hostname.toLowerCase();
    if (host === defaultHost) return true;
  } catch {
    /* INDEXER_BASE_URL is a static constant; this catch only
       defends against a future refactor where it could become
       user-supplied. */
  }
  if (host === "arch.network" || host.endsWith(".arch.network")) return true;
  return false;
}

/**
 * Default Wallet Hub API key baked into the build.
 *
 * Every Hub request must carry an `X-API-Key`; the value here belongs
 * to the "chrome-wallet" platform app on the deployed Hub. It is NOT
 * a secret in the cryptographic sense -- it's an installation-level
 * gate that lets the Hub revoke a bad release or rate-limit a misbehaving
 * client without per-user provisioning. (Individual wallet auth still
 * happens server-side via Turnkey + sub-org isolation.)
 *
 * Resolution order (first non-empty wins):
 *   1. `globalThis.__ARCH_WALLET_DEFAULT_HUB_API_KEY` (test/runtime override)
 *   2. `import.meta.env.WXT_HUB_API_KEY` (production build, set via CI secret)
 *   3. `import.meta.env.WXT_HUB_API_KEY_DEV` (developer .env.local)
 *   4. empty string -> Hub returns 401 until the user supplies one via Settings
 *
 * NO literal default is baked into source; this avoids re-leaking a key
 * if a build ever ships without env vars. The wallet-store migration
 * rewrites known stale keys (`LEGACY_HUB_API_KEY`) forward to the
 * env-supplied value.
 */
// Build-time keys are injected via `vite.define` in wxt.config.ts as
// `__ARCH_BUILD_HUB_API_KEY__` / `__ARCH_BUILD_INDEXER_API_KEY__`
// rather than `import.meta.env.WXT_HUB_API_KEY`. The Vite env path
// silently drops the value at substitution time in CI builds (Vite 8
// + Rolldown + Node 20) even though Vite's resolved env has the value
// -- using a private token bypasses that.
//
// Dev fallback (`WXT_HUB_API_KEY_DEV` in `.env.local`) still flows
// through Vite's standard env machinery; that path works because the
// dev server resolves it at request-time, not via Rolldown's bundle
// substitution.
declare const __ARCH_BUILD_HUB_API_KEY__: string;
const buildHubKey: string = __ARCH_BUILD_HUB_API_KEY__ || "";
const devHubKey: string =
  ((import.meta as unknown as { env?: Record<string, string | undefined> })
    .env?.WXT_HUB_API_KEY_DEV as string | undefined) ?? "";
export const DEFAULT_HUB_API_KEY =
  ((globalThis as any).__ARCH_WALLET_DEFAULT_HUB_API_KEY as string | undefined) ||
  buildHubKey ||
  devHubKey ||
  "";

export const MAX_RECENT_RECIPIENTS = 20;
export const MAX_CONTACTS = 100;

export const DEFAULT_STATE: AppState = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  initialized: false,
  locked: true,
  network: "testnet4",
  activeAccountId: null,
  accounts: [],
  connectedSites: {},
  hubBaseUrl: DEFAULT_HUB_BASE_URL,
  hubApiKey: DEFAULT_HUB_API_KEY,
  indexerBaseUrl: "",
  indexerApiKey: "",
  openAs: "popup",
  recentRecipients: [],
  contacts: [],
  autoLockMinutes: 60,
  sentryOptIn: false,
  debugMode: false,
};
