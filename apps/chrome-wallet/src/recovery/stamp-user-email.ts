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

export class RecoveryEmailStampError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoveryEmailStampError";
  }
}

type PlannedUpdate = {
  update: RecoveryEmailTurnkeyUpdate;
  account: WalletAccount;
};

async function clientFor(account: WalletAccount) {
  await ensureSigningSessionForAccount(account);
  const client = sessionManager.getClient(account.id);
  if (!client) {
    if (account.authMethod === "email") throw new EmailSessionNeededError(account);
    throw new RecoveryEmailStampError("Open this wallet, then confirm the email again.");
  }
  return client;
}

async function activityStatus(client: { getActivity: (input: { organizationId: string; activityId: string }) => Promise<any> }, organizationId: string, activityId: string): Promise<string | undefined> {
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
 */
export async function stampTurnkeyUserEmail(params: {
  account: WalletAccount;
  verificationToken: string;
  updates: RecoveryEmailTurnkeyUpdate[];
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

  const seen = new Set<string>();
  for (const { account } of planned) {
    if (seen.has(account.id)) continue;
    seen.add(account.id);
    if (account.authMethod === "email") {
      const live = await sessionManager.ensureClient(account.id);
      if (!live) throw new EmailSessionNeededError(account);
    } else {
      await ensureSigningSessionForAccount(account);
      if (!sessionManager.getClient(account.id)) {
        throw new RecoveryEmailStampError("Open this wallet, then confirm the email again.");
      }
    }
  }

  for (const { update, account } of planned) {
    const client = await clientFor(account);
    const current = await (client as any).getUser({
      organizationId: update.organizationId,
      userId: update.userId,
    });
    const held = String(current?.user?.userEmail ?? current?.userEmail ?? "").trim().toLowerCase();
    if (held === update.userEmail.trim().toLowerCase()) continue;

    const res: any = await (client as any).updateUserEmail({
      type: "ACTIVITY_TYPE_UPDATE_USER_EMAIL",
      timestampMs: String(Date.now()),
      organizationId: update.organizationId,
      parameters: {
        userId: update.userId,
        userEmail: update.userEmail,
        verificationToken: params.verificationToken,
      },
    });
    let status = res?.activity?.status as string | undefined;
    const activityId = res?.activity?.id as string | undefined;
    if (status === "ACTIVITY_STATUS_PENDING" && activityId) {
      status = await activityStatus(client as any, update.organizationId, activityId);
    }
    if (status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new RecoveryEmailStampError("Could not update the wallet email");
    }
  }
}
