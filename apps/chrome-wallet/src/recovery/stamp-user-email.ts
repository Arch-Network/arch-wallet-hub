import type { WalletAccount } from "../state/types";
import { isTurnkeyAccount } from "../state/types";
import {
  EmailSessionNeededError,
  ensureSigningSessionForAccount,
} from "../session/ensure-signing-session";
import { sessionManager } from "../session/SessionManager";
import type { RecoveryEmailTurnkeyUpdate } from "@arch-network/wallet-hub-sdk";

/**
 * Write the proved address on each sub-org with the user's own session.
 * The Hub parent key can read those users and cannot stamp this activity.
 */
export async function stampTurnkeyUserEmail(params: {
  account: WalletAccount;
  verificationToken: string;
  updates: RecoveryEmailTurnkeyUpdate[];
}): Promise<void> {
  if (!isTurnkeyAccount(params.account)) {
    throw new Error("This wallet cannot update its recovery email.");
  }
  await ensureSigningSessionForAccount(params.account);
  const client = sessionManager.getClient(params.account.id);
  if (!client) {
    throw new EmailSessionNeededError(params.account);
  }
  for (const update of params.updates) {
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
    const status = res?.activity?.status;
    if (status && status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error("Could not update the wallet email");
    }
  }
}
