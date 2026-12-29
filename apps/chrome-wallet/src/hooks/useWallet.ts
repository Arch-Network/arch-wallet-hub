import { isInToolbarPopup } from "../utils/runtime-context";
import { isConnectApproval } from "../messaging/approval-surface";
import { useState, useEffect, useCallback, useRef } from "react";
import { walletStore } from "../state/wallet-store";
import { invalidateClientCache } from "../utils/sdk";
import { keystoreStatus, UNLOCKED_MARKER_KEY, type MigrationStatus } from "../crypto/keystore-public";
import type { AppState, WalletAccount, NetworkId, RecipientAsset, Contact } from "../state/types";
import { DEFAULT_STATE } from "../state/types";
import { OPEN_AS_KEY } from "../state/open-as-preference";
import { openSigningSessionAfterUnlock } from "../session/unlock-signing-session";
import { reportUserActive } from "../utils/user-activity";
import { runViewTransition } from "../components/motion/viewTransition";

export interface WalletStateBundle {
  state: AppState;
  migration: MigrationStatus;
  loading: boolean;
}

// getState() decrypts a fresh copy on every call, and pages key fetch
// effects on `state` / `activeAccount`, so unchanged content must keep
// the previous object identity or every refresh refetches.
function reuseUnchanged(prev: AppState, next: AppState): AppState {
  if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
  return {
    ...next,
    accounts: next.accounts.map((account) => {
      const old = prev.accounts.find((a) => a.id === account.id);
      return old && JSON.stringify(old) === JSON.stringify(account) ? old : account;
    }),
  };
}

export function useWallet() {
  const [state, setState] = useState<AppState>(DEFAULT_STATE);
  const [migration, setMigration] = useState<MigrationStatus>({ kind: "fresh" });
  const [loading, setLoading] = useState(true);
  const wasLockedRef = useRef(false);

  const refresh = useCallback(async () => {
    const [s, m] = await Promise.all([
      walletStore.getState(),
      keystoreStatus.getMigrationStatus(),
    ]);
    const isUnlocking =
      wasLockedRef.current && !s.locked && s.initialized && s.accounts.length > 0;
    wasLockedRef.current = s.locked;
    const apply = () => {
      setState((prev) => reuseUnchanged(prev, s));
      setMigration(m);
      setLoading(false);
    };
    if (isUnlocking) {
      runViewTransition(apply, { type: "unlock", from: "/unlock" });
    } else {
      apply();
    }
  }, []);

  useEffect(() => {
    refresh();
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if ("arch_wallet_keystore" in changes || "arch_wallet_state" in changes || OPEN_AS_KEY in changes) {
        refresh();
      }
    };
    chrome.storage.local.onChanged.addListener(listener);
    let sessionListener: ((c: Record<string, chrome.storage.StorageChange>) => void) | null = null;
    try {
      // The unlocked marker is the only session-storage key that says
      // something about wallet state. Send-form checkpoints, Hub tokens, Turnkey
      // snapshots and pending requests also live there, and refreshing on
      // their writes re-renders every page that keys effects on wallet state.
      sessionListener = (changes) => {
        if (UNLOCKED_MARKER_KEY in changes) refresh();
      };
      chrome.storage.session?.onChanged.addListener(sessionListener);
    } catch {
      sessionListener = null;
    }
    return () => {
      chrome.storage.local.onChanged.removeListener(listener);
      if (sessionListener) {
        try {
          chrome.storage.session?.onChanged.removeListener(sessionListener);
        } catch {
          /* ignore */
        }
      }
    };
  }, [refresh]);

  const activeAccount: WalletAccount | null =
    state.accounts.find((a) => a.id === state.activeAccountId) ?? null;

  return {
    state,
    migration,
    loading,
    activeAccount,
    refresh,
    setNetwork: async (n: NetworkId) => {
      await walletStore.setNetwork(n);
      invalidateClientCache();
      await refresh();
    },
    lock: async () => {
      await walletStore.lock();
      await refresh();
    },
    unlock: async (password: string) => {
      // Step 1: decrypt the keystore. Throws on bad password.
      await walletStore.unlock(password);
      // Step 2: best-effort, open a Turnkey session for the active
      // account. Never throws and never re-locks the keystore. Connecting
      // a site signs nothing, so it must not ask for a passkey.
      if (!isInToolbarPopup() && !(await isConnectApproval(window.location.hash))) await openSigningSessionAfterUnlock();
      await refresh();
    },
    sealLegacy: async (password: string) => {
      if (migration.kind !== "needs_password") return;
      await walletStore.sealLegacyState(password, migration.legacyState);
      await refresh();
    },
    setAutoLockMinutes: async (minutes: number) => {
      await walletStore.setAutoLockMinutes(minutes);
      // The background re-reads the setting when it reschedules, so
      // the new delay applies now instead of at the next navigation.
      reportUserActive();
      await refresh();
    },
    addRecentRecipient: async (entry: {
      address: string;
      asset: RecipientAsset;
      network: NetworkId;
      mint?: string;
      label?: string;
    }) => {
      await walletStore.addRecentRecipient(entry);
      await refresh();
    },
    removeRecentRecipient: async (entry: {
      address: string;
      asset: RecipientAsset;
      network: NetworkId;
      mint?: string;
    }) => {
      await walletStore.removeRecentRecipient(entry);
      await refresh();
    },
    clearRecentRecipients: async () => {
      await walletStore.clearRecentRecipients();
      await refresh();
    },
    upsertContact: async (entry: Omit<Contact, "createdAt" | "updatedAt">) => {
      await walletStore.upsertContact(entry);
      await refresh();
    },
    removeContact: async (entry: { address: string; network: NetworkId; mint?: string }) => {
      await walletStore.removeContact(entry);
      await refresh();
    },
  };
}
