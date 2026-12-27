import type { WalletAccount } from "../state/types";
import { isTurnkeyAccount } from "../state/types";
import { walletStore } from "../state/wallet-store";
import {
  EmailSessionNeededError,
  ensureSigningSessionForAccount,
} from "../session/ensure-signing-session";
import { sessionManager } from "../session/SessionManager";
import type { RecoveryEmailTurnkeyUpdate } from "@arch-network/wallet-hub-sdk";

const PENDING_POLL_LIMIT = 20;
const PENDING_POLL_MS = 500;
const PROGRESS_PREFIX = "recovery_email_stamp_";

export class RecoveryEmailStampError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoveryEmailStampError";
  }
}

export class RecoveryEmailTokenExpiredError extends Error {
  constructor() {
    super("This confirmation expired. Request a new code to finish updating the remaining wallets.");
    this.name = "RecoveryEmailTokenExpiredError";
  }
}

type PlannedUpdate = {
  update: RecoveryEmailTurnkeyUpdate;
  account: WalletAccount;
};

const memoryProgress = new Map<string, string[]>();

function progressKey(challengeId: string): string {
  return `${PROGRESS_PREFIX}${challengeId}`;
}

async function loadDone(challengeId: string | undefined): Promise<Set<string>> {
  if (!challengeId) return new Set();
  try {
    const key = progressKey(challengeId);
    const stored = await chrome.storage.session.get(key);
    const list = stored?.[key];
    if (Array.isArray(list)) return new Set(list.filter((row) => typeof row === "string"));
  } catch {
    // Tests and non-extension contexts keep progress in memory.
  }
  return new Set(memoryProgress.get(challengeId) ?? []);
}

async function saveDone(challengeId: string | undefined, done: Set<string>): Promise<void> {
  if (!challengeId) return;
  const list = [...done];
  memoryProgress.set(challengeId, list);
  try {
    await chrome.storage.session.set({ [progressKey(challengeId)]: list });
  } catch {
    // Memory progress is enough when session storage is unavailable.
  }
}

export function verificationTokenExpired(token: string, now = Date.now()): boolean {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return false;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(padded)) as { exp?: unknown };
    const exp = Number(claims.exp);
    if (!Number.isFinite(exp)) return false;
    const expMs = exp > 1e12 ? exp : exp * 1000;
    return now >= expMs;
  } catch {
    return false;
  }
}

async function clientFor(account: WalletAccount) {
  if (account.authMethod === "email") {
    const live = await sessionManager.ensureClient(account.id);
    if (!live) throw new EmailSessionNeededError(account);
    return live;
  }
  await ensureSigningSessionForAccount(account);
  const client = sessionManager.getClient(account.id);
  if (!client) {
    throw new RecoveryEmailStampError("Open this wallet, then confirm the email again.");
  }
  return client;
}

async function activityStatus(
  client: { getActivity: (input: { organizationId: string; activityId: string }) => Promise<any> },
  organizationId: string,
  activityId: string,
): Promise<string | undefined> {
  for (let attempt = 0; attempt < PENDING_POLL_LIMIT; attempt++) {
    const res = await client.getActivity({ organizationId, activityId });
    const status = res?.activity?.status as string | undefined;
    if (status && status !== "ACTIVITY_STATUS_PENDING") return status;
    if (attempt + 1 < PENDING_POLL_LIMIT) {
      await new Promise((resolve) => setTimeout(resolve, PENDING_POLL_MS));
    }
  }
  return "ACTIVITY_STATUS_PENDING";
}

/**
 * Write the proved address on each sub-org with that wallet's own session.
 * The Hub parent key can read those users and cannot stamp this activity.
 * SessionManager holds one live session, so this opens one wallet at a time
 * and never reopens a wallet that is already done.
 */
export async function stampTurnkeyUserEmail(params: {
  account: WalletAccount;
  verificationToken: string;
  updates: RecoveryEmailTurnkeyUpdate[];
  challengeId?: string;
}): Promise<void> {
  if (!isTurnkeyAccount(params.account)) {
    throw new RecoveryEmailStampError("This wallet cannot update its recovery email.");
  }
  if (params.updates.length === 0) return;

  const state = await walletStore.getState();
  const planned: PlannedUpdate[] = [];
  for (const update of params.updates) {
    const owner = state.accounts.find((row) => row.organizationId === update.organizationId);
    if (!owner || !isTurnkeyAccount(owner)) {
      throw new RecoveryEmailStampError(
        "This device cannot update every wallet for this email. Open each wallet here, then try again.",
      );
    }
    planned.push({ update, account: owner });
  }

  const done = await loadDone(params.challengeId);

  for (const { update, account } of planned) {
    if (done.has(update.organizationId)) continue;
    if (verificationTokenExpired(params.verificationToken)) {
      throw new RecoveryEmailTokenExpiredError();
    }

    const client = await clientFor(account);
    const current = await (client as any).getUser({
      organizationId: update.organizationId,
      userId: update.userId,
    });
    const held = String(current?.user?.userEmail ?? current?.userEmail ?? "").trim().toLowerCase();
    if (held === update.userEmail.trim().toLowerCase()) {
      done.add(update.organizationId);
      await saveDone(params.challengeId, done);
      continue;
    }

    let res: any;
    try {
      res = await (client as any).updateUserEmail({
        type: "ACTIVITY_TYPE_UPDATE_USER_EMAIL",
        timestampMs: String(Date.now()),
        organizationId: update.organizationId,
        parameters: {
          userId: update.userId,
          userEmail: update.userEmail,
          verificationToken: params.verificationToken,
        },
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (/expir/i.test(text) || verificationTokenExpired(params.verificationToken)) {
        throw new RecoveryEmailTokenExpiredError();
      }
      throw err;
    }
    let status = res?.activity?.status as string | undefined;
    const activityId = res?.activity?.id as string | undefined;
    if (status === "ACTIVITY_STATUS_PENDING" && activityId) {
      status = await activityStatus(client as any, update.organizationId, activityId);
    }
    if (status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new RecoveryEmailStampError("Could not update the wallet email");
    }
    done.add(update.organizationId);
    await saveDone(params.challengeId, done);
  }
}
