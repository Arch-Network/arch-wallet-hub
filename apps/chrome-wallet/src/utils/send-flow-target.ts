import type { NetworkId } from "../state/types";

/**
 * The account + network a Send flow belongs to. A review (prepared
 * PSBT, resolved recipient, amount checked against a balance) is only
 * valid for the target it was built for; switching account or network
 * from the header must send the user back to the form, and Confirm
 * must refuse to sign a review built for another target.
 */
export interface SendFlowTarget {
  accountId: string;
  network: NetworkId;
}

export function sendFlowTarget(
  accountId: string | null | undefined,
  network: NetworkId,
): SendFlowTarget | null {
  return accountId ? { accountId, network } : null;
}

export function sameSendFlowTarget(
  a: SendFlowTarget | null,
  b: SendFlowTarget | null,
): boolean {
  return !!a && !!b && a.accountId === b.accountId && a.network === b.network;
}

/**
 * What changed between two targets, for the "review again" notice.
 * Null when nothing did, or when there was no account before (the
 * wallet finishing its first load is not a switch).
 */
export function sendFlowSwitch(
  prev: SendFlowTarget | null,
  next: SendFlowTarget | null,
): "account" | "network" | null {
  if (!prev || sameSendFlowTarget(prev, next)) return null;
  if (!next || prev.accountId !== next.accountId) return "account";
  return "network";
}

export function sendFlowSwitchNotice(change: "account" | "network"): string {
  return change === "account"
    ? "Account changed — review again."
    : "Network changed — review again.";
}
