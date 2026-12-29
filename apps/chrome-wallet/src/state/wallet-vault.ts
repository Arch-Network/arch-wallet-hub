/**
 * The decrypted wallet state and everything that reads or changes it.
 *
 * Service worker only. The encryption key and the recovery phrases stay in
 * this realm: wallet pages call these methods through `vault-client.ts`,
 * and what they get back never contains `localSeeds` or `localPassphrases`
 * (`publicState`). The one exception is `getLocalSeed`, which needs the
 * password again.
 */
import {
  type AppState,
  type ConnectedSite,
  type Contact,
  type LocalAccountKey,
  type NetworkId,
  type RecentRecipient,
  type RecipientAsset,
  type SiteCapabilities,
  type SitePermissions,
  type SiteSpendingCaps,
  type StoredState,
  type WalletAccount,
  DEFAULT_SITE_PERMISSIONS,
  DEFAULT_STATE,
  MAX_CONTACTS,
  MAX_RECENT_RECIPIENTS,
  isAllowedHubBaseUrl,
  isAllowedIndexerBaseUrl,
} from "./types";
import { pendingRequestsStore } from "../messaging/pending-requests";
import type { PendingRequest } from "../messaging/types";
import { applyDiagnosticsRuntime } from "../utils/log";
import type { SpendDecision } from "../utils/spend-decision";
import { keystore } from "../crypto/keystore";
import { KeystoreLockedError } from "../crypto/keystore-public";
import { withKeystoreLock } from "../crypto/keystore-lock";
import {
  deriveLocalTaprootAccounts,
  signLocalArchPayload,
  signLocalPsbt,
} from "../crypto/local-seed";
import { writeAccountHints } from "./account-hints";
import { clearConnectedOriginsIndex, syncConnectedOriginsIndex } from "./connected-origins-index";
import { rotateInstallId } from "./install-id";
import { applyLocalKey } from "./local-account-keys";
import { readOpenAsPreference, writeOpenAsPreference } from "./open-as-preference";
import { permissionsForConnect, spendingCapsOf, withCaps } from "./site-permissions";
import {
  addSpend,
  isCounted,
  readLedger,
  readLegacyLedger,
  refundClaim,
  removeLegacyLedger,
} from "./spend-ledger";
import { type SpendCheck, checkSpend, isCap } from "./spend-policy";
import { upsertAccountInState } from "./upsert-account";
import { migrateState } from "./wallet-migrations";

const REQUEST_GONE = "This request is no longer available. It may have been answered in another wallet window.";

/** The state as wallet pages may see it. */
function publicState(state: StoredState): AppState {
  const { localSeeds: _seeds, localPassphrases: _passphrases, spendLedger: _ledger, ...rest } = state;
  return rest;
}

async function readUnlockedState(): Promise<{ state: StoredState; migrated: boolean }> {
  const raw = (await keystore.read()) as any;
  if (!raw) throw new KeystoreLockedError();
  const { state, migrated } = migrateState(raw);
  state.locked = false;
  return { state, migrated };
}

/**
 * Apply `mutate` to the stored state and save the result, with no other
 * update running in between. Every change to the encrypted state goes
 * through here: a state read earlier must not be written back, it may be
 * out of date by then.
 *
 * `mutate` runs under the keystore lock, so it is synchronous. It returns
 * false when it changed nothing and there is nothing to save.
 */
async function updateState(mutate: (state: StoredState) => false | void): Promise<StoredState> {
  return withKeystoreLock(async () => {
    const { state } = await readUnlockedState();
    if (mutate(state) !== false) await savePlaintextState(state);
    return state;
  });
}

/** Save what `migrateState` changes, starting from the state stored now. */
function persistMigration(): Promise<StoredState> {
  return updateState(() => {});
}

type WalletSelection = Pick<AppState, "activeAccountId" | "network">;
const selectionListeners = new Set<(selection: WalletSelection) => void>();

/** Worker-only. Report each committed selection before a later write can replace it. */
export function onWalletSelectionSaved(listener: (selection: WalletSelection) => void): void {
  selectionListeners.add(listener);
}

function notifySelection({ activeAccountId, network }: WalletSelection): void {
  selectionListeners.forEach((listener) => listener({ activeAccountId, network }));
}

/** Call inside `withKeystoreLock`; see `updateState`. */
async function savePlaintextState(state: StoredState): Promise<void> {
  await keystore.write(state);
  notifySelection(state);
  // Keep the public recoverable-account hint in sync with every
  // keystore write so the Unlock screen never gets stale gating
  // information. Best-effort: hint write failures don't fail the
  // real save.
  void writeAccountHints(state);
  // Mirror connected origins into the index the service worker reads
  // while locked (see connected-origins-index.ts).
  await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
}

async function seedOf(accountId: string): Promise<{ mnemonic: string; passphrase: string }> {
  const { state } = await readUnlockedState();
  const mnemonic = state.localSeeds?.[accountId];
  if (!mnemonic) throw new Error(`No local recovery phrase found for account ${accountId}.`);
  return { mnemonic, passphrase: state.localPassphrases?.[accountId] ?? "" };
}

/**
 * Check `request` against its site's spend caps, and with `countFor` (the
 * claim approving it) count it in the same step, so that requests approved
 * at the same time can't each fit under a cap that they exceed together.
 */
async function checkRequest(
  request: PendingRequest,
  opts: { passwordConfirmed: boolean; countFor?: string },
): Promise<{ decision: SpendDecision; newlyCounted: boolean }> {
  const legacy = await readLegacyLedger(Date.now());
  let check!: SpendCheck;
  let newlyCounted = false;
  let imported = false;
  await updateState((state) => {
    const now = Date.now();
    imported = state.spendLedger === undefined;
    let ledger = readLedger(state.spendLedger ?? legacy, now);
    check = checkSpend(state, ledger, request, { now, passwordConfirmed: opts.passwordConfirmed });
    if (opts.countFor && check.ok && check.spend) {
      newlyCounted = !isCounted(ledger, check.spend);
      ledger = addSpend(ledger, { ...check.spend, claimId: opts.countFor });
    }
    if (ledger === state.spendLedger) return false;
    state.spendLedger = ledger;
  });
  if (imported) await removeLegacyLedger();
  return { decision: check.ok ? { ok: true } : check, newlyCounted };
}

/**
 * Take back what `claimId` counted, because nothing was signed for it.
 * Not a vault method: a page must not be able to free up a cap.
 */
export async function refundRequestSpend(claimId: string): Promise<void> {
  await updateState((state) => {
    if (!state.spendLedger) return false;
    state.spendLedger = refundClaim(readLedger(state.spendLedger, Date.now()), claimId);
  });
}

/**
 * Public-only "shell" state we return when the wallet is locked. It
 * carries just enough information for the App router to decide what UI
 * to show without needing decryption.
 */
function lockedShellState(initialized: boolean): AppState {
  return { ...DEFAULT_STATE, initialized, locked: true };
}

export const walletVault = {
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
    if (!migrated) return publicState(state);
    return publicState(
      await updateState((fresh) => {
        fresh.openAs = state.openAs;
      }),
    );
  },

  /**
   * Initial seal during onboarding. Encrypts the provided account into a
   * fresh keystore using the user's password. Returns the unlocked state.
   */
  async completeOnboarding(
    password: string,
    account: WalletAccount,
    network: NetworkId = DEFAULT_STATE.network,
    opts?: { localMnemonic?: string; localPassphrase?: string },
  ): Promise<AppState> {
    const initial: StoredState = {
      ...DEFAULT_STATE,
      network,
      initialized: true,
      locked: false,
      accounts: [account],
      activeAccountId: account.id,
      ...(opts?.localMnemonic
        ? { localSeeds: { [account.id]: opts.localMnemonic } }
        : {}),
      ...(opts?.localPassphrase
        ? { localPassphrases: { [account.id]: opts.localPassphrase } }
        : {}),
    };
    await withKeystoreLock(async () => {
      await keystore.seal(password, initial);
      notifySelection(initial);
      void writeAccountHints(initial);
      await clearConnectedOriginsIndex();
    });
    return publicState(initial);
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
      notifySelection(state);
      void writeAccountHints(state);
      await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
    });
    return publicState(state);
  },

  async addAccount(
    account: WalletAccount,
    opts?: { localMnemonic?: string; localPassphrase?: string },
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
      if (opts?.localPassphrase) {
        state.localPassphrases = {
          ...(state.localPassphrases ?? {}),
          [account.id]: opts.localPassphrase,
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
    const state = (await keystore.readWithPassword(password)) as Partial<StoredState>;
    return state.localSeeds?.[accountId] ?? null;
  },

  /** Optional extra passphrase stored with a seed wallet. Needs the password again. */
  async getLocalPassphrase(accountId: string, password: string): Promise<string | null> {
    const state = (await keystore.readWithPassword(password)) as Partial<StoredState>;
    return state.localPassphrases?.[accountId] ?? null;
  },

  /** The keys a recovery phrase controls on each network, for a wallet being created or imported. */
  async deriveLocalKeys(mnemonic: string, passphrase = ""): Promise<Record<NetworkId, LocalAccountKey>> {
    return deriveLocalTaprootAccounts(mnemonic, passphrase);
  },

  /** Sign with the phrase of `accountId`, using the key behind `signerAddress`. */
  async signLocalArchPayload(accountId: string, signerAddress: string, payloadHex: string): Promise<string> {
    const seed = await seedOf(accountId);
    return signLocalArchPayload(seed.mnemonic, signerAddress, payloadHex, seed.passphrase);
  },

  /** Each input is signed with the key its prevout is locked to. */
  async signLocalPsbt(accountId: string, psbtHex: string, inputsToSign?: readonly number[]): Promise<string> {
    const seed = await seedOf(accountId);
    return signLocalPsbt(seed.mnemonic, psbtHex, inputsToSign, seed.passphrase);
  },

  /**
   * Put a recovered wallet back into the existing state (replacing the
   * row for the same wallet, else adding it) and make it active.
   */
  async recoverAccount(account: WalletAccount): Promise<AppState> {
    return publicState(
      await updateState((state) => {
        upsertAccountInState(state, account, { keepExistingLabel: true });
      }),
    );
  },

  async setActiveAccount(accountId: string): Promise<void> {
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
   *
   * Resolves to whether there was such an account to remove.
   */
  async forgetAccount(accountId: string): Promise<boolean> {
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
      if (state.localPassphrases && accountId in state.localPassphrases) {
        delete state.localPassphrases[accountId];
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
    // The old install id still names a Hub user with credentials;
    // keeping it would make the next onboarding fail with a 401.
    if (outcome === "wiped") await rotateInstallId();
    return outcome !== "unchanged";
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

  async isUnlocked(): Promise<boolean> {
    return keystore.isUnlocked();
  },

  /** Drops the key before anything is awaited. */
  async lock(): Promise<void> {
    await keystore.lock();
  },

  async unlock(password: string): Promise<AppState> {
    const raw = await keystore.unlock(password);
    const { state, migrated } = migrateState(raw);
    state.locked = false;
    if (migrated) return publicState(await persistMigration());
    // Builds the index and the hints for installs that predate them.
    void writeAccountHints(state);
    await syncConnectedOriginsIndex(Object.keys(state.connectedSites ?? {}));
    return publicState(state);
  },

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    await keystore.changePassword(oldPassword, newPassword);
  },

  /**
   * Record an approved connect, and make the account it was approved for
   * the active one: a site can't sign with any other. Keeps the origin's
   * spending caps, also from before a disconnect, and without explicit
   * `site.permissions` its other permissions too. Resolves with whether
   * the active account changed.
   */
  async connectSite(origin: string, site: ConnectedSite): Promise<boolean> {
    let switched = false;
    await updateState((state) => {
      const permissions = permissionsForConnect({
        supplied: site.permissions,
        existing: state.connectedSites[origin],
        retainedCaps: state.disconnectedSiteCaps?.[origin],
      });
      state.connectedSites[origin] = { ...site, permissions };
      // One write, so the site never hears that its account isn't active.
      if (state.activeAccountId !== site.accountId && state.accounts.some((a) => a.id === site.accountId)) {
        state.activeAccountId = site.accountId;
        switched = true;
      }
      if (state.disconnectedSiteCaps) delete state.disconnectedSiteCaps[origin];
    });
    return switched;
  },

  /** Everything but the spending caps, which need the password: `setSiteSpendingCaps`. */
  async setSitePermissions(origin: string, permissions: Partial<SiteCapabilities>): Promise<void> {
    await updateState((state) => {
      const site = state.connectedSites[origin];
      if (!site) return false;
      site.permissions = withCaps(
        { ...DEFAULT_SITE_PERMISSIONS, ...site.permissions, ...permissions },
        spendingCapsOf(site),
      );
    });
  },

  /**
   * Change a site's daily spending caps; undefined removes one. Needs the
   * password again: an unlocked wallet left open must not be enough to
   * lift a cap. Throws WrongPasswordError.
   */
  async setSiteSpendingCaps(origin: string, caps: SiteSpendingCaps, password: string): Promise<void> {
    for (const cap of [caps.spendingLimitSatsPerDay, caps.btcSpendingLimitSatsPerDay]) {
      if (cap !== undefined && !isCap(cap)) throw new Error("A spend cap must be a whole number, zero or more.");
    }
    await keystore.readWithPassword(password);
    await updateState((state) => {
      const site = state.connectedSites[origin];
      if (!site) throw new Error("This site is no longer connected.");
      site.permissions = withCaps(site.permissions ?? DEFAULT_SITE_PERMISSIONS, { ...spendingCapsOf(site), ...caps });
    });
  },

  /** Whether approving a request now would pass its site's spending caps. Counts nothing. */
  async checkRequestSpend(requestId: string): Promise<SpendDecision> {
    const request = await pendingRequestsStore.get(requestId);
    if (!request) return { ok: false, code: "REQUEST_REFUSED", reason: REQUEST_GONE };
    return (await checkRequest(request, { passwordConfirmed: false })).decision;
  },

  /**
   * Let the request `claimId` holds be signed and submitted, if its site's
   * spending caps allow it, and count it. The background signs, submits and
   * answers nothing without this. `password` confirms a request the caps
   * can't measure (spend-policy.ts). Throws WrongPasswordError.
   */
  async authorizeRequest(requestId: string, claimId: string, password?: string): Promise<SpendDecision> {
    const request = await pendingRequestsStore.get(requestId);
    if (request?.inFlight?.claimId !== claimId) return { ok: false, code: "REQUEST_REFUSED", reason: REQUEST_GONE };
    if (password !== undefined) await keystore.readWithPassword(password);
    const { decision, newlyCounted } = await checkRequest(request, {
      passwordConfirmed: password !== undefined,
      countFor: claimId,
    });
    if (!decision.ok) return decision;
    if (await pendingRequestsStore.authorize(requestId, claimId, { refundable: newlyCounted })) return decision;
    if (newlyCounted) await refundRequestSpend(claimId);
    return { ok: false, code: "REQUEST_REFUSED", reason: REQUEST_GONE };
  },

  /** Remove a connected site. Its spending caps are kept for the next connect. */
  async disconnectSite(origin: string): Promise<void> {
    await updateState((state) => {
      const caps = spendingCapsOf(state.connectedSites[origin]);
      delete state.connectedSites[origin];
      if (caps) state.disconnectedSiteCaps = { ...state.disconnectedSiteCaps, [origin]: caps };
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
    return publicState(migrated ? await persistMigration() : state);
  },
};

export type Vault = typeof walletVault;
