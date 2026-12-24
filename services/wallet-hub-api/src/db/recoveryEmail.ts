/**
 * Recovery-email confirmation state (migration 024).
 *
 * `recovery_email` is the address recovery and sign-in look up.
 * `recovery_email_pending` is an address waiting for a code. A pending
 * address is never written to `recovery_email`.
 */

import type { PoolClient } from "pg";

export type RecoveryEmailState = {
  id: string;
  recovery_email: string | null;
  recovery_email_pending: string | null;
  recovery_email_verified_at: string | null;
};

export async function getRecoveryEmailState(
  client: PoolClient,
  params: { appId: string; userId: string }
): Promise<RecoveryEmailState | null> {
  const res = await client.query<RecoveryEmailState>(
    `
      SELECT id, recovery_email, recovery_email_pending, recovery_email_verified_at
        FROM users
       WHERE app_id = $1 AND id = $2
    `,
    [params.appId, params.userId]
  );
  return res.rows[0] ?? null;
}

/** Store an address until its owner enters a code. Does not change recovery_email. */
export async function setPendingRecoveryEmail(
  client: PoolClient,
  params: { appId: string; userId: string; email: string }
): Promise<void> {
  const email = params.email.trim().toLowerCase();
  await client.query(
    `
      UPDATE users
         SET recovery_email_pending = $3::text,
             recovery_email_pending_at = NOW()
       WHERE id = $1 AND app_id = $2
    `,
    [params.userId, params.appId, email]
  );
}

/** Drop a pending address. The active recovery email is unchanged. */
export async function clearPendingRecoveryEmail(
  client: PoolClient,
  params: { appId: string; userId: string }
): Promise<void> {
  await client.query(
    `
      UPDATE users
         SET recovery_email_pending = NULL,
             recovery_email_pending_at = NULL
       WHERE id = $1 AND app_id = $2
    `,
    [params.userId, params.appId]
  );
}

/**
 * Make `email` the active recovery address after the inbox was proved.
 * Clears a matching pending value. Does not replace a different active
 * address unless `email` is the pending replacement.
 */
export async function activateConfirmedRecoveryEmail(
  client: PoolClient,
  params: { appId: string; userId: string; email: string }
): Promise<boolean> {
  const email = params.email.trim().toLowerCase();
  const res = await client.query(
    `
      UPDATE users
         SET recovery_email = $3::text,
             recovery_email_set_at = NOW(),
             recovery_email_verified_at = NOW(),
             recovery_email_pending = NULL,
             recovery_email_pending_at = NULL
       WHERE id = $1 AND app_id = $2
         AND (
           lower(COALESCE(recovery_email_pending, '')) = $3
           OR lower(COALESCE(recovery_email, '')) = $3
         )
    `,
    [params.userId, params.appId, email]
  );
  return res.rowCount === 1;
}

/**
 * After a sign-in code proved `email`, record it as the recovery address
 * when the user has none or already uses this one. A different active
 * address is left in place.
 */
export async function recordProvedRecoveryEmail(
  client: PoolClient,
  params: { appId: string; userId: string; email: string }
): Promise<void> {
  const email = params.email.trim().toLowerCase();
  await client.query(
    `
      UPDATE users
         SET recovery_email = $3::text,
             recovery_email_set_at = COALESCE(recovery_email_set_at, NOW()),
             recovery_email_verified_at = COALESCE(recovery_email_verified_at, NOW()),
             recovery_email_pending = CASE
               WHEN lower(COALESCE(recovery_email_pending, '')) = $3 THEN NULL
               ELSE recovery_email_pending
             END,
             recovery_email_pending_at = CASE
               WHEN lower(COALESCE(recovery_email_pending, '')) = $3 THEN NULL
               ELSE recovery_email_pending_at
             END
       WHERE id = $1 AND app_id = $2
         AND (recovery_email IS NULL OR lower(recovery_email) = $3)
    `,
    [params.userId, params.appId, email]
  );
}

/**
 * Record that a recovery or sign-in code proved the active address.
 * Leaves a different pending replacement untouched.
 */
export async function markActiveRecoveryEmailVerified(
  client: PoolClient,
  params: { appId: string; userId: string; emailHash: string; hashEmail: (email: string) => string }
): Promise<void> {
  const state = await getRecoveryEmailState(client, params);
  if (!state?.recovery_email) return;
  if (params.hashEmail(state.recovery_email) !== params.emailHash) return;
  await client.query(
    `
      UPDATE users
         SET recovery_email_verified_at = COALESCE(recovery_email_verified_at, NOW())
       WHERE id = $1 AND app_id = $2
         AND recovery_email IS NOT NULL
         AND lower(recovery_email) = lower($3)
    `,
    [params.userId, params.appId, state.recovery_email]
  );
}

export type RecoveryEmailConfirmationRow = {
  id: string;
  app_id: string;
  user_id: string | null;
  email_hash: string;
  otp_id: string | null;
  status: "pending" | "proved" | "reserved" | "consumed" | "expired" | "failed";
  attempts: number;
  otp_start_count: number;
  otp_started_at: string | null;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
  reserved_at: string | null;
  created_wallet: CreatedWalletRecord | null;
  verification_token: string | null;
};

export type CreatedWalletRecord = {
  subOrganizationId: string;
  rootUserId: string | null;
  walletId: string;
  addresses: string[];
  activityId: string;
  defaultAddress: string | null;
  defaultPublicKeyHex: string | null;
};

async function lockConfirmationSend(
  client: PoolClient,
  params: { appId: string; emailHash: string; userId: string | null; callerKey: string | null }
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [
    `confirm-send:${params.appId}:${params.emailHash}`
  ]);
  if (params.userId) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [
      `confirm-send-user:${params.appId}:${params.userId}`
    ]);
  }
  if (params.callerKey) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [
      `confirm-send-caller:${params.appId}:${params.callerKey}`
    ]);
  }
}

/** Codes reserved or sent to this address in the window, counted by send time. */
export async function countRecentConfirmationSends(
  client: PoolClient,
  params: { appId: string; emailHash: string; windowMs: number }
): Promise<number> {
  const res = await client.query<{ count: string }>(
    `
      SELECT COUNT(*)::text AS count
        FROM recovery_email_confirmation_sends
       WHERE app_id = $1
         AND email_hash = $2
         AND status IN ('reserved', 'sent')
         AND reserved_at > NOW() - ($3::int * INTERVAL '1 millisecond')
    `,
    [params.appId, params.emailHash, params.windowMs]
  );
  return Number(res.rows[0]?.count ?? 0);
}

/** Codes this user asked the Hub to send in the window, counted by send time. */
export async function countRecentConfirmationSendsForUser(
  client: PoolClient,
  params: { appId: string; userId: string; windowMs: number }
): Promise<number> {
  const res = await client.query<{ count: string }>(
    `
      SELECT COUNT(*)::text AS count
        FROM recovery_email_confirmation_sends
       WHERE app_id = $1
         AND user_id = $2
         AND status IN ('reserved', 'sent')
         AND reserved_at > NOW() - ($3::int * INTERVAL '1 millisecond')
    `,
    [params.appId, params.userId, params.windowMs]
  );
  return Number(res.rows[0]?.count ?? 0);
}

/** Pre-wallet sends from one caller in the window, across every address. */
export async function countRecentConfirmationSendsForCaller(
  client: PoolClient,
  params: { appId: string; callerKey: string; windowMs: number }
): Promise<number> {
  const res = await client.query<{ count: string }>(
    `
      SELECT COUNT(*)::text AS count
        FROM recovery_email_confirmation_sends
       WHERE app_id = $1
         AND caller_key = $2
         AND user_id IS NULL
         AND status IN ('reserved', 'sent')
         AND reserved_at > NOW() - ($3::int * INTERVAL '1 millisecond')
    `,
    [params.appId, params.callerKey, params.windowMs]
  );
  return Number(res.rows[0]?.count ?? 0);
}

export type ReservedConfirmationSend = {
  id: string;
};

/**
 * Reserve one send under the address, user, and caller locks. Returns
 * null when a limit or cooldown would be exceeded.
 */
export async function reserveConfirmationSend(
  client: PoolClient,
  params: {
    appId: string;
    userId: string | null;
    emailHash: string;
    callerKey: string | null;
    windowMs: number;
    maxPerEmail: number;
    maxPerUser: number;
    maxPerCaller: number;
    challengeId?: string;
    maxSendsPerChallenge: number;
    cooldownMs: number;
  }
): Promise<{ ok: true; send: ReservedConfirmationSend } | { ok: false; reason: "rate_limited" | "user_rate_limited" | "caller_rate_limited" | "challenge_limit" | "cooldown" }> {
  await lockConfirmationSend(client, params);
  if ((await countRecentConfirmationSends(client, params)) >= params.maxPerEmail) {
    return { ok: false, reason: "rate_limited" };
  }
  if (params.userId && (await countRecentConfirmationSendsForUser(client, { appId: params.appId, userId: params.userId, windowMs: params.windowMs })) >= params.maxPerUser) {
    return { ok: false, reason: "user_rate_limited" };
  }
  if (params.callerKey && (await countRecentConfirmationSendsForCaller(client, { appId: params.appId, callerKey: params.callerKey, windowMs: params.windowMs })) >= params.maxPerCaller) {
    return { ok: false, reason: "caller_rate_limited" };
  }
  if (params.challengeId) {
    const existing = await getConfirmationForUpdate(client, { appId: params.appId, id: params.challengeId });
    if (
      existing &&
      existing.user_id === params.userId &&
      existing.email_hash === params.emailHash &&
      existing.status === "pending" &&
      new Date(existing.expires_at).getTime() > Date.now()
    ) {
      if (existing.otp_start_count >= params.maxSendsPerChallenge) {
        return { ok: false, reason: "challenge_limit" };
      }
      const startedAt = existing.otp_started_at ? new Date(existing.otp_started_at).getTime() : 0;
      if (Date.now() - startedAt < params.cooldownMs) {
        return { ok: false, reason: "cooldown" };
      }
    }
  }
  const inserted = await client.query<ReservedConfirmationSend>(
    `
      INSERT INTO recovery_email_confirmation_sends
        (app_id, user_id, email_hash, caller_key, confirmation_id, status)
      VALUES ($1, $2, $3, $4, $5, 'reserved')
      RETURNING id
    `,
    [params.appId, params.userId, params.emailHash, params.callerKey, params.challengeId ?? null]
  );
  return { ok: true, send: inserted.rows[0]! };
}

export async function markConfirmationSendSent(
  client: PoolClient,
  params: { appId: string; id: string; confirmationId: string }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmation_sends
         SET status = 'sent',
             sent_at = NOW(),
             confirmation_id = $3
       WHERE app_id = $1 AND id = $2 AND status = 'reserved'
    `,
    [params.appId, params.id, params.confirmationId]
  );
}

export async function markConfirmationSendFailed(
  client: PoolClient,
  params: { appId: string; id: string }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmation_sends
         SET status = 'failed'
       WHERE app_id = $1 AND id = $2 AND status = 'reserved'
    `,
    [params.appId, params.id]
  );
}

export async function insertConfirmation(
  client: PoolClient,
  params: { appId: string; userId: string | null; emailHash: string; otpId: string; ttlMs: number }
): Promise<RecoveryEmailConfirmationRow> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      INSERT INTO recovery_email_confirmations
        (app_id, user_id, email_hash, otp_id, otp_start_count, otp_started_at, expires_at)
      VALUES ($1, $2, $3, $4, 1, NOW(), NOW() + ($5::int * INTERVAL '1 millisecond'))
      RETURNING *
    `,
    [params.appId, params.userId, params.emailHash, params.otpId, params.ttlMs]
  );
  return res.rows[0]!;
}

export async function getConfirmation(
  client: PoolClient,
  params: { appId: string; id: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `SELECT * FROM recovery_email_confirmations WHERE app_id = $1 AND id = $2`,
    [params.appId, params.id]
  );
  return res.rows[0] ?? null;
}

export async function getConfirmationForUpdate(
  client: PoolClient,
  params: { appId: string; id: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `SELECT * FROM recovery_email_confirmations WHERE app_id = $1 AND id = $2 FOR UPDATE`,
    [params.appId, params.id]
  );
  return res.rows[0] ?? null;
}

export async function recordConfirmationSend(
  client: PoolClient,
  params: { appId: string; id: string; otpId: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      UPDATE recovery_email_confirmations
         SET otp_id = $3,
             otp_start_count = otp_start_count + 1,
             otp_started_at = NOW()
       WHERE app_id = $1 AND id = $2 AND status = 'pending'
       RETURNING *
    `,
    [params.appId, params.id, params.otpId]
  );
  return res.rows[0] ?? null;
}

export async function incrementConfirmationAttempt(
  client: PoolClient,
  params: { appId: string; id: string; maxAttempts: number }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      UPDATE recovery_email_confirmations
         SET attempts = attempts + 1
       WHERE app_id = $1 AND id = $2 AND status = 'pending' AND attempts < $3
       RETURNING *
    `,
    [params.appId, params.id, params.maxAttempts]
  );
  return res.rows[0] ?? null;
}

export async function markConfirmationStatus(
  client: PoolClient,
  params: { appId: string; id: string; status: "proved" | "consumed" | "expired" | "failed"; ttlMs?: number }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmations
         SET status = $3,
             consumed_at = CASE WHEN $3 = 'consumed' THEN NOW() ELSE consumed_at END,
             verification_token = CASE
               WHEN $3 IN ('consumed', 'expired', 'failed') THEN NULL
               ELSE verification_token
             END,
             expires_at = CASE
               WHEN $3 = 'proved' AND $4::int IS NOT NULL
                 THEN NOW() + ($4::int * INTERVAL '1 millisecond')
               ELSE expires_at
             END
       WHERE app_id = $1 AND id = $2
    `,
    [params.appId, params.id, params.status, params.ttlMs ?? null]
  );
}

/** Move a pending challenge to proved. False when another request already did. */
export async function markConfirmationProved(
  client: PoolClient,
  params: { appId: string; id: string; ttlMs: number; verificationToken?: string | null }
): Promise<boolean> {
  const res = await client.query(
    `
      UPDATE recovery_email_confirmations
         SET status = 'proved',
             expires_at = NOW() + ($3::int * INTERVAL '1 millisecond'),
             verification_token = COALESCE($4, verification_token)
       WHERE app_id = $1 AND id = $2 AND status = 'pending'
    `,
    [params.appId, params.id, params.ttlMs, params.verificationToken ?? null]
  );
  return res.rowCount === 1;
}

export async function expireOpenConfirmationsForUser(
  client: PoolClient,
  params: { appId: string; userId: string }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmations
         SET status = 'expired',
             verification_token = NULL
       WHERE app_id = $1
         AND user_id = $2
         AND status IN ('pending', 'proved')
    `,
    [params.appId, params.userId]
  );
}

/** Expire abandoned challenges and drop any stored verification token. */
export async function expireAbandonedConfirmations(
  client: PoolClient,
  params: { appId: string }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmations
         SET status = CASE
               WHEN status IN ('pending', 'proved', 'reserved') THEN 'expired'
               ELSE status
             END,
             verification_token = NULL
       WHERE app_id = $1
         AND (
           (expires_at <= NOW() AND status IN ('pending', 'proved', 'reserved'))
           OR (verification_token IS NOT NULL AND status IN ('consumed', 'expired', 'failed'))
         )
    `,
    [params.appId]
  );
}

/**
 * Read a pre-wallet proof without changing it. The proof must belong to
 * this app, match the address, still be unexpired, and have no user.
 */
export async function findCreateProof(
  client: PoolClient,
  params: { appId: string; id: string; emailHash: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      SELECT * FROM recovery_email_confirmations
       WHERE app_id = $1
         AND id = $2
         AND user_id IS NULL
         AND email_hash = $3
         AND status IN ('proved', 'reserved')
         AND expires_at > NOW()
    `,
    [params.appId, params.id, params.emailHash]
  );
  return res.rows[0] ?? null;
}

/**
 * Hold a proved create proof so a second request cannot use it. A proof
 * that is already reserved is returned so a retry can resume the same
 * sub-org.
 */
export async function reserveCreateProof(
  client: PoolClient,
  params: { appId: string; id: string; emailHash: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const locked = await getConfirmationForUpdate(client, { appId: params.appId, id: params.id });
  if (
    !locked ||
    locked.user_id !== null ||
    locked.email_hash !== params.emailHash ||
    new Date(locked.expires_at).getTime() <= Date.now()
  ) {
    return null;
  }
  if (locked.status === "reserved") {
    // A retry may resume only after the created wallet was recorded.
    // A second create while the first is still in flight, or after a
    // crash before that record, would make a second sub-org.
    return locked.created_wallet ? locked : null;
  }
  if (locked.status !== "proved") return null;
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      UPDATE recovery_email_confirmations
         SET status = 'reserved',
             reserved_at = NOW()
       WHERE app_id = $1 AND id = $2 AND status = 'proved'
       RETURNING *
    `,
    [params.appId, params.id]
  );
  return res.rows[0] ?? null;
}

export async function recordReservedCreateWallet(
  client: PoolClient,
  params: { appId: string; id: string; wallet: CreatedWalletRecord }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmations
         SET created_wallet = $3::jsonb
       WHERE app_id = $1 AND id = $2 AND status = 'reserved'
    `,
    [params.appId, params.id, JSON.stringify(params.wallet)]
  );
}

/** Consume a reserved proof in the same transaction that saves the wallet. */
export async function consumeReservedCreateProof(
  client: PoolClient,
  params: { appId: string; id: string; emailHash: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const res = await client.query<RecoveryEmailConfirmationRow>(
    `
      UPDATE recovery_email_confirmations
         SET status = 'consumed',
             consumed_at = NOW(),
             verification_token = NULL
       WHERE app_id = $1
         AND id = $2
         AND user_id IS NULL
         AND email_hash = $3
         AND status = 'reserved'
       RETURNING *
    `,
    [params.appId, params.id, params.emailHash]
  );
  return res.rows[0] ?? null;
}

/** Put a reserved proof back when Turnkey definitely rejected the create. */
export async function releaseCreateProof(
  client: PoolClient,
  params: { appId: string; id: string }
): Promise<void> {
  await client.query(
    `
      UPDATE recovery_email_confirmations
         SET status = 'proved',
             reserved_at = NULL
       WHERE app_id = $1
         AND id = $2
         AND status = 'reserved'
         AND created_wallet IS NULL
    `,
    [params.appId, params.id]
  );
}

/**
 * Use a pre-wallet proof once. The proof must belong to this app, match
 * the address, still be unexpired, and not already have a user.
 */
export async function consumeCreateProof(
  client: PoolClient,
  params: { appId: string; id: string; emailHash: string }
): Promise<RecoveryEmailConfirmationRow | null> {
  const reserved = await reserveCreateProof(client, params);
  if (!reserved) return null;
  return consumeReservedCreateProof(client, params);
}
