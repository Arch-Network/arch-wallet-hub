/**
 * The wallet POST /recovery/email/signin/verify will open for an inbox,
 * before it creates one. /recovery/email/init must offer that same wallet:
 * the extension stores a Google (or any later email sign-in) wallet as
 * authMethod "email" and unlocks it through /init, not through /signin.
 *
 * Order, matching sign-in:
 *   1. The wallet already pinned to this email (`verified_email`).
 *   2. The sign-in wallet of the person whose primary email is verified.
 *   3. The sign-in wallet of the person with a verified email identity
 *      (primary email may differ, and so may `recovery_email`).
 *   4. Otherwise the legacy sole email wallet registered to `recovery_email`.
 *      An unverified identity is not an owner: it is the oldest
 *      recovery_email, which was never proved. A verified person with no
 *      sign-in wallet does not fall through to that lookup either.
 */

import type { PoolClient } from "pg";
import {
  getIdentity,
  getPerson,
  getPersonByVerifiedEmail,
  type PersonRow
} from "../db/identities.js";
import {
  findEmailWalletByRecoveryEmail,
  findEmailWalletByVerifiedEmail,
  listTurnkeyResourcesForUserForApp,
  type EmailWalletRow,
  type TurnkeyResourceRow
} from "../db/queries.js";

/**
 * An email or OAuth wallet this person can open with OTP. Passkey wallets
 * are not reusable here: pinning one is permanent, and the passkey
 * sub-org's user email is not this inbox.
 */
function selectSignInWallet(resources: TurnkeyResourceRow[], rootOrganizationId: string): TurnkeyResourceRow | null {
  const usable = resources.filter(
    (r) =>
      (r.auth_method === "email" || r.auth_method === "oauth") &&
      r.organization_id !== rootOrganizationId &&
      r.turnkey_root_user_id &&
      r.default_address &&
      r.verified_email === null
  );
  return usable.find((r) => r.auth_method === "email") ?? usable.find((r) => r.auth_method === "oauth") ?? null;
}

/** The person `email` is already verified on, and their sign-in wallet if they have one. */
async function findVerifiedPersonWallet(
  client: PoolClient,
  params: { appId: string; email: string; rootOrganizationId: string }
): Promise<{ person: PersonRow; wallet: EmailWalletRow | null } | null> {
  const person = await getPersonByVerifiedEmail(client, params);
  if (!person) return null;
  const resources = await listTurnkeyResourcesForUserForApp(client, { appId: params.appId, userId: person.id });
  const wallet = selectSignInWallet(resources, params.rootOrganizationId);
  return { person, wallet: wallet ? { ...wallet, external_user_id: person.external_user_id } : null };
}

async function walletForVerifiedIdentity(
  client: PoolClient,
  params: { appId: string; email: string; rootOrganizationId: string }
): Promise<{ person: PersonRow; wallet: EmailWalletRow | null } | null> {
  const identity = await getIdentity(client, { appId: params.appId, kind: "email", subject: params.email.trim().toLowerCase() });
  if (!identity?.verified_at) return null;
  const person = await getPerson(client, { appId: params.appId, userId: identity.user_id });
  if (!person) throw new Error("Verified email identity has no person");
  const resources = await listTurnkeyResourcesForUserForApp(client, { appId: params.appId, userId: person.id });
  const wallet = selectSignInWallet(resources, params.rootOrganizationId);
  return { person, wallet: wallet ? { ...wallet, external_user_id: person.external_user_id } : null };
}

export type ExistingSignInWallet = {
  /** Wallet sign-in would open. Null when sign-in would create one. */
  wallet: EmailWalletRow | null;
  /**
   * Set when the email is already verified on a person but no wallet is
   * pinned yet. Sign-in creates the wallet for this person instead of a
   * new one, and does not consult `recovery_email`.
   */
  verifiedPerson: PersonRow | null;
};

export async function resolveExistingSignInWallet(
  client: PoolClient,
  params: { appId: string; email: string; rootOrganizationId: string }
): Promise<ExistingSignInWallet> {
  const pinned = await findEmailWalletByVerifiedEmail(client, params);
  if (pinned) return { wallet: pinned, verifiedPerson: null };

  const verified =
    (await findVerifiedPersonWallet(client, params)) ??
    (await walletForVerifiedIdentity(client, params));
  if (verified) return { wallet: verified.wallet, verifiedPerson: verified.person };

  return {
    wallet: await findEmailWalletByRecoveryEmail(client, params),
    verifiedPerson: null
  };
}
