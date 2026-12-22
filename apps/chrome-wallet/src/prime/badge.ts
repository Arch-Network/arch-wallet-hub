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
    await action.setBadgeBackgroundColor({ color: BADGE_COLORS[badge] });
    if (action.setBadgeTextColor) {
      await action.setBadgeTextColor({ color: "#ffffff" });
    }
    await action.setBadgeText({ text: "!" });
  } catch {
    /* badge updates are best-effort */
  }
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

    const snapshot = await deps.client.getPortfolio({
      network: state.network,
      publicKeyHex: account.publicKeyHex,
      archAddress: account.archAddress,
      force: deps.force,
    });

    if (snapshot.status !== "ok") {
      await clearPrimeBadge(action);
      return "none";
    }

    const { badge } = evaluatePrimeHealth(snapshot.account);
    await applyPrimeBadge(badge, action);
    return badge;
  } catch {
    await clearPrimeBadge(action);
    return "none";
  }
}
