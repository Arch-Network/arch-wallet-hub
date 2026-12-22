import type { AppState } from "../state/types";
import type { ArchPrimeClient } from "./client";
import { evaluatePrimeHealth } from "./health";
import type { PrimeBadgeState } from "./types";

const BADGE_COLORS: Record<Exclude<PrimeBadgeState, "none">, string> = {
  warning: "#d97706",
  critical: "#dc2626",
};

export interface BadgeActionApi {
  setBadgeText: (details: chrome.action.BadgeTextDetails) => Promise<void> | void;
  setBadgeBackgroundColor: (details: chrome.action.BadgeColorDetails) => Promise<void> | void;
  setBadgeTextColor?: (details: chrome.action.BadgeColorDetails) => Promise<void> | void;
}

export async function clearPrimeBadge(action: BadgeActionApi | undefined = chrome.action): Promise<void> {
  if (!action?.setBadgeText) return;
  try {
    await action.setBadgeText({ text: "" });
  } catch {
    /* badge updates are best-effort */
  }
}

export async function applyPrimeBadge(
  badge: PrimeBadgeState,
  action: BadgeActionApi | undefined = chrome.action,
): Promise<void> {
  if (!action?.setBadgeText) return;
  if (badge === "none") {
    await clearPrimeBadge(action);
    return;
  }
  try {
    // Issued together: a clear asked for afterwards must not land between them.
    await Promise.all([
      action.setBadgeBackgroundColor({ color: BADGE_COLORS[badge] }),
      action.setBadgeTextColor?.({ color: "#ffffff" }),
      action.setBadgeText({ text: "!" }),
    ]);
  } catch {
    /* badge updates are best-effort */
  }
}

let epoch = 0;

/** Call on lock, unlock, and any change of account or network: reads already under way are stale. */
export function invalidatePrimeBadge(): void {
  epoch++;
}

/** Taken before a read; says afterwards whether the wallet moved on meanwhile. */
export function capturePrimeBadgeEpoch(): () => boolean {
  const startedAt = epoch;
  return () => startedAt === epoch;
}

export interface RefreshPrimeBadgeDeps {
  isUnlocked: () => Promise<boolean>;
  isAlertsEnabled: () => Promise<boolean>;
  getState: () => Promise<Pick<AppState, "network" | "accounts" | "activeAccountId">>;
  client: Pick<ArchPrimeClient, "getPortfolio">;
  action?: BadgeActionApi;
  force?: boolean;
}

/**
 * Apply the badge for a portfolio read for `accountId`, if it still applies.
 * Returns what was applied.
 */
export async function commitPrimeBadge(
  badge: PrimeBadgeState,
  read: { accountId: string | null | undefined; isCurrent: () => boolean },
  deps: Pick<RefreshPrimeBadgeDeps, "isUnlocked" | "isAlertsEnabled" | "getState" | "action">,
): Promise<PrimeBadgeState> {
  const action = deps.action ?? chrome.action;
  const alertsEnabled = await deps.isAlertsEnabled();
  const state = await deps.getState();
  const unlocked = await deps.isUnlocked();
  // Nothing is awaited between these checks and the badge calls, so a lock can't slip in.
  if (!unlocked || !alertsEnabled || state.network !== "mainnet") {
    await clearPrimeBadge(action);
    return "none";
  }
  // Overtaken: whatever changed the wallet reads again, and the badge is that read's.
  if (!read.isCurrent() || state.activeAccountId !== read.accountId) return "none";
  await applyPrimeBadge(badge, action);
  return badge;
}

/**
 * Poll Arch Prime margin health and update the extension toolbar badge.
 * Always clears immediately when locked, disabled, on testnet, flat, or errored.
 */
export async function refreshPrimeBadge(deps: RefreshPrimeBadgeDeps): Promise<PrimeBadgeState> {
  const action = deps.action ?? chrome.action;
  try {
    if (!(await deps.isUnlocked())) {
      await clearPrimeBadge(action);
      return "none";
    }
    if (!(await deps.isAlertsEnabled())) {
      await clearPrimeBadge(action);
      return "none";
    }

    const state = await deps.getState();
    if (state.network !== "mainnet") {
      await clearPrimeBadge(action);
      return "none";
    }

    const account = state.accounts.find((a) => a.id === state.activeAccountId);
    if (!account) {
      await clearPrimeBadge(action);
      return "none";
    }

    const isCurrent = capturePrimeBadgeEpoch();
    const snapshot = await deps.client.getPortfolio({
      network: state.network,
      publicKeyHex: account.publicKeyHex,
      archAddress: account.archAddress,
      force: deps.force,
    });

    const badge = snapshot.status === "ok" ? evaluatePrimeHealth(snapshot.account).badge : "none";
    return await commitPrimeBadge(badge, { accountId: account.id, isCurrent }, deps);
  } catch {
    await clearPrimeBadge(action);
    return "none";
  }
}
