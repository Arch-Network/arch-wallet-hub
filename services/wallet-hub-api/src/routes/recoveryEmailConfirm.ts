/**
 * Confirm a recovery email with a code sent to that address.
 *
 *   GET  /recovery/email/status
 *     Session. Masked active and pending addresses, and whether the
 *     active address still needs a code.
 *
 *   POST /recovery/email/confirm/start  { email }
 *     Session. Stores the address as pending, emails a code with
 *     INIT_OTP_V3, and returns a challenge. The active recovery
 *     address is unchanged until verify succeeds.
 *
 *   POST /recovery/email/confirm/verify  { challengeId, encryptedOtpBundle }
 *     Session. VERIFY_OTP_V2. On success the pending address becomes
 *     the active recovery address and is written to the user's
 *     Turnkey root users.
 *
 * The challenge is bound to the session user, the app, and the exact
 * address. Codes expire, are single use, and have an attempt limit.
 * Answers do not say whether the address is registered to anyone.
 */

import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import {
  activateConfirmedRecoveryEmail,
  countRecentConfirmations,
  getConfirmation,
  getConfirmationForUpdate,
  getRecoveryEmailState,
  incrementConfirmationAttempt,
  insertConfirmation,
  markConfirmationStatus,
  recordConfirmationSend,
  setPendingRecoveryEmail
} from "../db/recoveryEmail.js";
import { claimEmailIdentity, setVerifiedPrimaryEmail } from "../db/identities.js";
import { listTurnkeyResourcesForUserForApp } from "../db/queries.js";
import {
  hashEmailForRateLimit,
  maskEmail,
  otpUserIdentifier
} from "../db/recovery.js";
import { getTurnkeyClient } from "../turnkey/store.js";
import { turnkeyErrorText } from "../turnkey/clientError.js";
import { auditEvent } from "../audit/audit.js";
import { validateSigninEmail } from "../recovery/emailValidation.js";
import { initOtpEmailParams, readOtpVerification } from "./recoverySignin.js";
import { buildOtpEmailCustomization } from "../recovery/otpEmailCustomization.js";

const CONFIRM_TTL_MS = 10 * 60 * 1000;
const CONFIRM_MAX_STARTS = 10;
const CONFIRM_WINDOW_MS = 60 * 60 * 1000;
const CONFIRM_MAX_ATTEMPTS = 5;
const CONFIRM_MAX_SENDS = 5;
const CONFIRM_RESEND_COOLDOWN_MS = 30 * 1000;
const VERIFICATION_TOKEN_TTL_SECONDS = "300";

const StatusResponse = Type.Object({
  recoveryEmailMasked: Type.Union([Type.String(), Type.Null()]),
  pendingEmailMasked: Type.Union([Type.String(), Type.Null()]),
  verified: Type.Boolean(),
  needsConfirmation: Type.Boolean()
});

const StartBody = Type.Object({
  email: Type.String({ minLength: 3, maxLength: 320 }),
  challengeId: Type.Optional(Type.String({ format: "uuid" }))
});

const StartResponse = Type.Object({
  challengeId: Type.String(),
  otpEncryptionTargetBundle: Type.String(),
  emailMasked: Type.String(),
  expiresAt: Type.String(),
  alreadyVerified: Type.Boolean()
});

const VerifyBody = Type.Object({
  challengeId: Type.String({ format: "uuid" }),
  encryptedOtpBundle: Type.String({ minLength: 1 })
});

const VerifyResponse = Type.Object({
  verified: Type.Boolean(),
  recoveryEmailMasked: Type.String()
});

async function audit(
  request: { id: string },
  params: {
    appId: string;
    userId: string | null;
    eventType: string;
    entityId: string | null;
    payloadJson: Record<string, unknown>;
    outcome: "requested" | "succeeded" | "failed";
    turnkeyActivityId?: string | null;
  }
) {
  await withDbTransaction(getDbPool(), (client) =>
    auditEvent({
      client,
      appId: params.appId,
      requestId: request.id,
      userId: params.userId,
      eventType: params.eventType,
      entityType: "recovery_email_confirmation",
      entityId: params.entityId,
      turnkeyActivityId: params.turnkeyActivityId ?? null,
      turnkeyRequestId: null,
      payloadJson: params.payloadJson,
      outcome: params.outcome
    })
  );
}

async function syncTurnkeyRecoveryEmail(params: {
  appId: string;
  userId: string;
  email: string;
  rootOrganizationId: string;
}): Promise<void> {
  const resources = await withDbTransaction(getDbPool(), (client) =>
    listTurnkeyResourcesForUserForApp(client, { appId: params.appId, userId: params.userId })
  );
  const turnkey = getTurnkeyClient();
  for (const row of resources) {
    if (!row.turnkey_root_user_id) continue;
    if (row.organization_id === params.rootOrganizationId) continue;
    await turnkey.updateUserEmail({
      organizationId: row.organization_id,
      userId: row.turnkey_root_user_id,
      userEmail: params.email
    });
  }
}

export function registerRecoveryEmailConfirmRoutes(server: FastifyInstance) {
  server.get(
    "/recovery/email/status",
    {
      preHandler: [server.requireSession],
      schema: {
        summary: "Recovery email confirmation status for the signed-in user",
        tags: ["recovery"],
        response: { 200: StatusResponse }
      }
    },
    async (request, reply) => {
      const session = request.session;
      if (!session) return reply.unauthorized("Missing session");
      const state = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryEmailState(client, { appId: session.appId, userId: session.userId })
      );
      if (!state) return reply.notFound("Unknown user");
      const verified = state.recovery_email_verified_at !== null;
      const needsConfirmation = Boolean(
        state.recovery_email_pending || (state.recovery_email && !verified)
      );
      return {
        recoveryEmailMasked: state.recovery_email ? maskEmail(state.recovery_email) : null,
        pendingEmailMasked: state.recovery_email_pending ? maskEmail(state.recovery_email_pending) : null,
        verified,
        needsConfirmation
      };
    }
  );

  server.post(
    "/recovery/email/confirm/start",
    {
      preHandler: [server.requireSession],
      schema: {
        summary: "Send a code to confirm a recovery email",
        tags: ["recovery"],
        body: StartBody,
        response: { 200: StartResponse }
      }
    },
    async (request, reply) => {
      const session = request.session;
      if (!session) return reply.unauthorized("Missing session");
      const { appId, userId } = session;
      const body = request.body as typeof StartBody.static;
      const checked = validateSigninEmail(body.email);
      if (!checked.ok) {
        return reply.code(400).send({
          statusCode: 400,
          error: checked.code,
          code: checked.code,
          message: checked.message
        });
      }
      const email = checked.email.trim().toLowerCase();
      const emailHash = hashEmailForRateLimit(email);
      const emailMasked = maskEmail(email);

      const state = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryEmailState(client, { appId, userId })
      );
      if (!state) return reply.notFound("Unknown user");

      if (
        state.recovery_email &&
        state.recovery_email.toLowerCase() === email &&
        state.recovery_email_verified_at &&
        !state.recovery_email_pending
      ) {
        return {
          challengeId: "00000000-0000-4000-8000-000000000000",
          otpEncryptionTargetBundle: "",
          emailMasked,
          expiresAt: new Date().toISOString(),
          alreadyVerified: true
        };
      }

      const recent = await withDbTransaction(getDbPool(), (client) =>
        countRecentConfirmations(client, { appId, emailHash, windowMs: CONFIRM_WINDOW_MS })
      );
      if (recent >= CONFIRM_MAX_STARTS) {
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_start",
          entityId: null,
          payloadJson: { reason: "rate_limited", emailHash, recent },
          outcome: "failed"
        });
        return reply.tooManyRequests("Too many confirmation codes. Try again later.");
      }

      if (body.challengeId) {
        const existing = await withDbTransaction(getDbPool(), (client) =>
          getConfirmation(client, { appId, id: body.challengeId! })
        );
        if (
          existing &&
          existing.user_id === userId &&
          existing.email_hash === emailHash &&
          existing.status === "pending" &&
          new Date(existing.expires_at).getTime() > Date.now()
        ) {
          const startedAt = existing.otp_started_at ? new Date(existing.otp_started_at).getTime() : 0;
          if (existing.otp_start_count >= CONFIRM_MAX_SENDS) {
            return reply.tooManyRequests("Too many codes sent. Start again later.");
          }
          if (Date.now() - startedAt < CONFIRM_RESEND_COOLDOWN_MS) {
            return reply.tooManyRequests("Wait before requesting another code.");
          }
        }
      }

      await withDbTransaction(getDbPool(), (client) =>
        setPendingRecoveryEmail(client, { appId, userId, email })
      );

      let otp: { otpId: string; otpEncryptionTargetBundle: string; activityId: string };
      try {
        otp = await getTurnkeyClient().initOtp({
          contact: email,
          userIdentifier: otpUserIdentifier(appId, email),
          expirationSeconds: String(CONFIRM_TTL_MS / 1000),
          ...initOtpEmailParams(buildOtpEmailCustomization(server.config as Record<string, unknown>))
        });
      } catch (err) {
        request.log.warn({ appId, emailHash, err: turnkeyErrorText(err) }, "recovery_email.confirm_start.otp_failed");
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_start",
          entityId: null,
          payloadJson: { reason: "otp_failed", emailHash },
          outcome: "failed"
        });
        return reply.internalServerError("Failed to send verification code");
      }

      const challenge = await withDbTransaction(getDbPool(), async (client) => {
        if (body.challengeId) {
          const existing = await getConfirmationForUpdate(client, { appId, id: body.challengeId });
          if (
            existing &&
            existing.user_id === userId &&
            existing.email_hash === emailHash &&
            existing.status === "pending"
          ) {
            const updated = await recordConfirmationSend(client, {
              appId,
              id: existing.id,
              otpId: otp.otpId
            });
            if (updated) return updated;
          }
        }
        return insertConfirmation(client, {
          appId,
          userId,
          emailHash,
          otpId: otp.otpId,
          ttlMs: CONFIRM_TTL_MS
        });
      });

      await audit(request, {
        appId,
        userId,
        eventType: "recovery_email.confirm_start",
        entityId: challenge.id,
        payloadJson: { emailHash, sendCount: challenge.otp_start_count },
        outcome: "succeeded",
        turnkeyActivityId: otp.activityId
      });

      return {
        challengeId: challenge.id,
        otpEncryptionTargetBundle: otp.otpEncryptionTargetBundle,
        emailMasked,
        expiresAt: challenge.expires_at,
        alreadyVerified: false
      };
    }
  );

  server.post(
    "/recovery/email/confirm/verify",
    {
      preHandler: [server.requireSession],
      schema: {
        summary: "Confirm a recovery email with the code sent to that address",
        tags: ["recovery"],
        body: VerifyBody,
        response: { 200: VerifyResponse }
      }
    },
    async (request, reply) => {
      const session = request.session;
      if (!session) return reply.unauthorized("Missing session");
      const { appId, userId } = session;
      const body = request.body as typeof VerifyBody.static;

      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getConfirmation(client, { appId, id: body.challengeId })
      );
      if (!challenge || challenge.user_id !== userId) {
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityId: body.challengeId,
          payloadJson: { reason: challenge ? "wrong_user" : "unknown_challenge" },
          outcome: "failed"
        });
        return reply.notFound("Unknown challenge");
      }
      if (challenge.status !== "pending") {
        return reply.gone("Challenge already used or expired");
      }
      if (new Date(challenge.expires_at).getTime() <= Date.now()) {
        await withDbTransaction(getDbPool(), (client) =>
          markConfirmationStatus(client, { appId, id: challenge.id, status: "expired" })
        );
        return reply.gone("Challenge expired");
      }
      if (!challenge.otp_id) {
        return reply.badRequest("Verification code has not been sent");
      }

      const counted = await withDbTransaction(getDbPool(), (client) =>
        incrementConfirmationAttempt(client, {
          appId,
          id: challenge.id,
          maxAttempts: CONFIRM_MAX_ATTEMPTS
        })
      );
      if (!counted) {
        await withDbTransaction(getDbPool(), (client) =>
          markConfirmationStatus(client, { appId, id: challenge.id, status: "failed" })
        );
        return reply.tooManyRequests("Too many verification attempts");
      }

      let verificationToken: string;
      let activityId: string;
      try {
        ({ verificationToken, activityId } = await getTurnkeyClient().verifyOtp({
          otpId: challenge.otp_id,
          encryptedOtpBundle: body.encryptedOtpBundle,
          expirationSeconds: VERIFICATION_TOKEN_TTL_SECONDS
        }));
      } catch (err) {
        request.log.warn(
          { appId, challengeId: challenge.id, attempt: counted.attempts, err: turnkeyErrorText(err) },
          "recovery_email.confirm_verify.rejected"
        );
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityId: challenge.id,
          payloadJson: { reason: "invalid_code", attempt: counted.attempts, emailHash: challenge.email_hash },
          outcome: "failed"
        });
        return reply.unauthorized("Invalid or expired code");
      }

      const verification = readOtpVerification(verificationToken);
      const email = verification.contact.trim().toLowerCase();
      if (hashEmailForRateLimit(email) !== challenge.email_hash) {
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityId: challenge.id,
          payloadJson: { reason: "email_mismatch" },
          outcome: "failed"
        });
        return reply.badRequest("That code was sent to a different address");
      }

      const state = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryEmailState(client, { appId, userId })
      );
      const pending = state?.recovery_email_pending?.toLowerCase() ?? null;
      const active = state?.recovery_email?.toLowerCase() ?? null;
      if (pending !== email && active !== email) {
        return reply.badRequest("That code does not match the address waiting to be confirmed");
      }

      try {
        await syncTurnkeyRecoveryEmail({
          appId,
          userId,
          email,
          rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID
        });
      } catch (err) {
        request.log.warn(
          { appId, userId, emailHash: challenge.email_hash, err: turnkeyErrorText(err) },
          "recovery_email.confirm_verify.turnkey_update_failed"
        );
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityId: challenge.id,
          payloadJson: { reason: "turnkey_update_failed", emailHash: challenge.email_hash },
          outcome: "failed"
        });
        return reply.internalServerError("Could not finish confirming this email");
      }

      const activated = await withDbTransaction(getDbPool(), async (client) => {
        const locked = await getConfirmationForUpdate(client, { appId, id: challenge.id });
        if (!locked || locked.status !== "pending" || locked.user_id !== userId) return false;
        const ok = await activateConfirmedRecoveryEmail(client, { appId, userId, email });
        if (!ok) return false;
        const claim = await claimEmailIdentity(client, { appId, userId, email });
        if (!claim.ok) return false;
        await setVerifiedPrimaryEmail(client, { appId, userId, email });
        await markConfirmationStatus(client, { appId, id: challenge.id, status: "consumed" });
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityType: "recovery_email_confirmation",
          entityId: challenge.id,
          turnkeyActivityId: activityId,
          turnkeyRequestId: null,
          payloadJson: { emailHash: challenge.email_hash },
          outcome: "succeeded"
        });
        return true;
      });

      if (!activated) {
        return reply.conflict("This email could not be confirmed for this account");
      }

      return { verified: true, recoveryEmailMasked: maskEmail(email) };
    }
  );
}
