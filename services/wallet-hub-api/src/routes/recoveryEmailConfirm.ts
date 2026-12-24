/**
 * Confirm a recovery email with a code sent to that address.
 *
 *   GET  /recovery/email/status
 *     Session. Masked active and pending addresses, and whether the
 *     active address still needs a code.
 *
 *   POST /recovery/email/confirm/start  { email }
 *     Session, or no session when confirming before a wallet exists.
 *     Emails a code with INIT_OTP_V3. A signed-in user also stores the
 *     address as pending. The active recovery address is unchanged
 *     until the inbox is proved and Turnkey already shows that address,
 *     or the user's own session writes it and the Hub reads it back.
 *
 *   POST /recovery/email/confirm/verify  { challengeId, encryptedOtpBundle }
 *     VERIFY_OTP_V2. Before a wallet exists, a successful code returns a
 *     proof the create route can consume. For a signed-in user, the Hub
 *     reads the Turnkey user. If Turnkey already holds the address, the
 *     Hub marks it confirmed. If Turnkey holds a different address or
 *     none, the Hub returns the targets the user's session must update.
 *
 *   POST /recovery/email/confirm/complete  { challengeId }
 *     Session. Reads the Turnkey user again and activates the address
 *     only when Turnkey shows it.
 *
 *   POST /recovery/email/confirm/cancel
 *     Session. Clears a pending address. The active address stays.
 *
 * The challenge is bound to the app, the exact address, and the session
 * user when one is present. Codes expire, are single use, and have an
 * attempt limit. Answers do not say whether the address is registered
 * to anyone. Confirming a recovery email does not claim the sign-in
 * identity.
 */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import {
  activateConfirmedRecoveryEmail,
  clearPendingRecoveryEmail,
  expireAbandonedConfirmations,
  expireOpenConfirmationsForUser,
  getConfirmation,
  getConfirmationForUpdate,
  getRecoveryEmailState,
  incrementConfirmationAttempt,
  insertConfirmation,
  markConfirmationProved,
  markConfirmationSendFailed,
  markConfirmationSendSent,
  markConfirmationStatus,
  recordConfirmationSend,
  reserveConfirmationSend,
  setPendingRecoveryEmail
} from "../db/recoveryEmail.js";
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
import { resolveSessionToken, SESSION_TOKEN_PREFIX } from "../auth/sessionToken.js";
import { setDefaultRateLimitGroup } from "../plugins/rateLimit.js";

const CONFIRM_TTL_MS = 10 * 60 * 1000;
const CONFIRM_MAX_SENDS_PER_EMAIL = 10;
const CONFIRM_MAX_SENDS_PER_USER = 10;
const CONFIRM_MAX_SENDS_PER_CALLER_DEFAULT = 100;
const CONFIRM_WINDOW_MS = 60 * 60 * 1000;
const CONFIRM_MAX_ATTEMPTS = 5;
const CONFIRM_MAX_SENDS = 5;
const CONFIRM_RESEND_COOLDOWN_MS = 30 * 1000;
const VERIFICATION_TOKEN_TTL_SECONDS = "300";
const PROOF_TTL_MS = 10 * 60 * 1000;

const StatusResponse = Type.Object({
  recoveryEmailMasked: Type.Union([Type.String(), Type.Null()]),
  pendingEmailMasked: Type.Union([Type.String(), Type.Null()]),
  verified: Type.Boolean(),
  needsConfirmation: Type.Boolean()
});

const StartBody = Type.Object({
  email: Type.String({ minLength: 3, maxLength: 320 }),
  challengeId: Type.Optional(Type.String({ format: "uuid" })),
  /** Confirm before a wallet exists. The proof is not bound to a session user. */
  forCreate: Type.Optional(Type.Boolean())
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

const TurnkeyUpdateTarget = Type.Object({
  organizationId: Type.String(),
  userId: Type.String(),
  userEmail: Type.String()
});

const VerifyResponse = Type.Object({
  verified: Type.Boolean(),
  recoveryEmailMasked: Type.String(),
  proofId: Type.Optional(Type.String()),
  needsTurnkeyUpdate: Type.Optional(Type.Boolean()),
  verificationToken: Type.Optional(Type.String()),
  challengeId: Type.Optional(Type.String()),
  turnkeyUpdates: Type.Optional(Type.Array(TurnkeyUpdateTarget))
});

const CompleteBody = Type.Object({
  challengeId: Type.String({ format: "uuid" })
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

function sessionBearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  const token = match?.[1];
  if (!token || !token.startsWith(SESSION_TOKEN_PREFIX)) return null;
  return token;
}

async function attachOptionalSession(request: FastifyRequest): Promise<"ok" | "invalid"> {
  if (request.session) return "ok";
  const token = sessionBearer(request);
  if (!token) return "ok";
  const appId = request.app?.appId;
  if (!appId) return "invalid";
  const principal = await withDbTransaction(getDbPool(), (client) =>
    resolveSessionToken(client, { token, appId })
  );
  if (!principal) return "invalid";
  request.session = principal;
  return "ok";
}

type TurnkeyEmailTarget = {
  organizationId: string;
  userId: string;
  userEmail: string | null;
};

async function readTurnkeyEmails(params: {
  appId: string;
  userId: string;
  rootOrganizationId: string;
}): Promise<TurnkeyEmailTarget[]> {
  const resources = await withDbTransaction(getDbPool(), (client) =>
    listTurnkeyResourcesForUserForApp(client, { appId: params.appId, userId: params.userId })
  );
  const turnkey = getTurnkeyClient();
  const targets: TurnkeyEmailTarget[] = [];
  for (const row of resources) {
    if (!row.turnkey_root_user_id) continue;
    if (row.organization_id === params.rootOrganizationId) continue;
    const user = await turnkey.getUser({
      organizationId: row.organization_id,
      userId: row.turnkey_root_user_id
    });
    targets.push({
      organizationId: row.organization_id,
      userId: row.turnkey_root_user_id,
      userEmail: user.userEmail
    });
  }
  return targets;
}

function turnkeyShowsEmail(targets: TurnkeyEmailTarget[], email: string): boolean {
  if (targets.length === 0) return false;
  return targets.every((target) => (target.userEmail ?? "").trim().toLowerCase() === email);
}

async function activateIfTurnkeyShows(params: {
  request: FastifyRequest;
  appId: string;
  userId: string;
  email: string;
  challengeId: string;
  emailHash: string;
  activityId: string | null;
  rootOrganizationId: string;
}): Promise<"activated" | "mismatch" | "conflict"> {
  const targets = await readTurnkeyEmails({
    appId: params.appId,
    userId: params.userId,
    rootOrganizationId: params.rootOrganizationId
  });
  if (!turnkeyShowsEmail(targets, params.email)) return "mismatch";

  const activated = await withDbTransaction(getDbPool(), async (client) => {
    const locked = await getConfirmationForUpdate(client, { appId: params.appId, id: params.challengeId });
    if (!locked || locked.user_id !== params.userId) return false;
    if (locked.status !== "pending" && locked.status !== "proved") return false;
    const ok = await activateConfirmedRecoveryEmail(client, {
      appId: params.appId,
      userId: params.userId,
      email: params.email
    });
    if (!ok) return false;
    await markConfirmationStatus(client, { appId: params.appId, id: locked.id, status: "consumed" });
    await auditEvent({
      client,
      appId: params.appId,
      requestId: params.request.id,
      userId: params.userId,
      eventType: "recovery_email.confirm_verify",
      entityType: "recovery_email_confirmation",
      entityId: locked.id,
      turnkeyActivityId: params.activityId,
      turnkeyRequestId: null,
      payloadJson: { emailHash: params.emailHash },
      outcome: "succeeded"
    });
    return true;
  });
  return activated ? "activated" : "conflict";
}

export function registerRecoveryEmailConfirmRoutes(server: FastifyInstance) {
  setDefaultRateLimitGroup(server, "recovery");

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
      schema: {
        summary: "Send a code to confirm a recovery email",
        tags: ["recovery"],
        body: StartBody,
        response: { 200: StartResponse }
      }
    },
    async (request, reply) => {
      const attached = await attachOptionalSession(request);
      if (attached === "invalid") return reply.unauthorized("Invalid or expired session token");
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");
      const session = request.session ?? null;
      const body = request.body as typeof StartBody.static;
      const forCreate = body.forCreate === true;
      if (!forCreate && !session) return reply.unauthorized("Missing session");
      const userId = forCreate ? null : session!.userId;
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

      if (userId) {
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
      }

      await withDbTransaction(getDbPool(), (client) =>
        expireAbandonedConfirmations(client, { appId })
      );
      // request.ip is the client address after one trusted proxy hop.
      // A missing address skips the caller cap instead of sharing one bucket.
      const callerIp = typeof request.ip === "string" ? request.ip.trim() : "";
      const callerKey = forCreate && callerIp ? callerIp : null;
      const maxPerCaller =
        server.config.RECOVERY_EMAIL_CONFIRM_MAX_SENDS_PER_CALLER ?? CONFIRM_MAX_SENDS_PER_CALLER_DEFAULT;
      const reserved = await withDbTransaction(getDbPool(), (client) =>
        reserveConfirmationSend(client, {
          appId,
          userId,
          emailHash,
          callerKey,
          windowMs: CONFIRM_WINDOW_MS,
          maxPerEmail: CONFIRM_MAX_SENDS_PER_EMAIL,
          maxPerUser: CONFIRM_MAX_SENDS_PER_USER,
          maxPerCaller,
          challengeId: body.challengeId,
          maxSendsPerChallenge: CONFIRM_MAX_SENDS,
          cooldownMs: CONFIRM_RESEND_COOLDOWN_MS
        })
      );
      if (!reserved.ok) {
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_start",
          entityId: body.challengeId ?? null,
          payloadJson: { reason: reserved.reason, emailHash },
          outcome: "failed"
        });
        if (reserved.reason === "challenge_limit") {
          return reply.tooManyRequests("Too many codes sent. Start again later.");
        }
        if (reserved.reason === "cooldown") {
          return reply.tooManyRequests("Wait before requesting another code.");
        }
        return reply.tooManyRequests("Too many confirmation codes. Try again later.");
      }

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
        await withDbTransaction(getDbPool(), (client) =>
          markConfirmationSendFailed(client, { appId, id: reserved.send.id })
        );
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
        let row = null as Awaited<ReturnType<typeof insertConfirmation>> | null;
        if (body.challengeId) {
          const existing = await getConfirmationForUpdate(client, { appId, id: body.challengeId });
          if (
            existing &&
            existing.user_id === userId &&
            existing.email_hash === emailHash &&
            existing.status === "pending"
          ) {
            row = await recordConfirmationSend(client, {
              appId,
              id: existing.id,
              otpId: otp.otpId
            });
          }
        }
        if (!row) {
          row = await insertConfirmation(client, {
            appId,
            userId,
            emailHash,
            otpId: otp.otpId,
            ttlMs: CONFIRM_TTL_MS
          });
        }
        if (userId) {
          await setPendingRecoveryEmail(client, { appId, userId, email });
        }
        await markConfirmationSendSent(client, { appId, id: reserved.send.id, confirmationId: row.id });
        return row;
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
      schema: {
        summary: "Confirm a recovery email with the code sent to that address",
        tags: ["recovery"],
        body: VerifyBody,
        response: { 200: VerifyResponse }
      }
    },
    async (request, reply) => {
      const attached = await attachOptionalSession(request);
      if (attached === "invalid") return reply.unauthorized("Invalid or expired session token");
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");
      const session = request.session ?? null;
      const body = request.body as typeof VerifyBody.static;

      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getConfirmation(client, { appId, id: body.challengeId })
      );
      const userId = challenge?.user_id ?? null;
      if (!challenge || (challenge.user_id !== null && challenge.user_id !== session?.userId)) {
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
      if (challenge.status === "proved" && !userId) {
        if (new Date(challenge.expires_at).getTime() <= Date.now()) {
          await withDbTransaction(getDbPool(), (client) =>
            markConfirmationStatus(client, { appId, id: challenge.id, status: "expired" })
          );
          return reply.gone("Challenge expired");
        }
        return reply.gone("Request a new code to confirm this email");
      }
      if (challenge.status === "proved" && userId) {
        if (new Date(challenge.expires_at).getTime() <= Date.now()) {
          await withDbTransaction(getDbPool(), (client) =>
            markConfirmationStatus(client, { appId, id: challenge.id, status: "expired" })
          );
          return reply.gone("Challenge expired");
        }
      } else if (challenge.status !== "pending") {
        return reply.gone("Challenge already used or expired");
      } else if (new Date(challenge.expires_at).getTime() <= Date.now()) {
        await withDbTransaction(getDbPool(), (client) =>
          markConfirmationStatus(client, { appId, id: challenge.id, status: "expired" })
        );
        return reply.gone("Challenge expired");
      }

      let verificationToken = challenge.verification_token;
      let activityId: string | null = null;
      let email: string;

      if (challenge.status === "pending") {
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
        email = verification.contact.trim().toLowerCase();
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

        const proved = await withDbTransaction(getDbPool(), (client) =>
          markConfirmationProved(client, {
            appId,
            id: challenge.id,
            ttlMs: PROOF_TTL_MS,
            verificationToken: userId ? verificationToken : null
          })
        );
        if (!proved) return reply.conflict("This email could not be confirmed");
      } else {
        const state = userId
          ? await withDbTransaction(getDbPool(), (client) => getRecoveryEmailState(client, { appId, userId }))
          : null;
        email = (state?.recovery_email_pending ?? state?.recovery_email ?? "").trim().toLowerCase();
        if (!email || hashEmailForRateLimit(email) !== challenge.email_hash) {
          return reply.badRequest("That code does not match the address waiting to be confirmed");
        }
      }

      if (!userId) {
        await withDbTransaction(getDbPool(), (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery_email.confirm_verify",
            entityType: "recovery_email_confirmation",
            entityId: challenge.id,
            turnkeyActivityId: activityId,
            turnkeyRequestId: null,
            payloadJson: { emailHash: challenge.email_hash, proof: true },
            outcome: "succeeded"
          })
        );
        return {
          verified: true,
          recoveryEmailMasked: maskEmail(email),
          proofId: challenge.id
        };
      }

      const state = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryEmailState(client, { appId, userId })
      );
      const pending = state?.recovery_email_pending?.toLowerCase() ?? null;
      const active = state?.recovery_email?.toLowerCase() ?? null;
      if (pending !== email && active !== email) {
        return reply.badRequest("That code does not match the address waiting to be confirmed");
      }

      let targets: TurnkeyEmailTarget[];
      try {
        targets = await readTurnkeyEmails({
          appId,
          userId,
          rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID
        });
      } catch (err) {
        request.log.warn(
          { appId, userId, emailHash: challenge.email_hash, err: turnkeyErrorText(err) },
          "recovery_email.confirm_verify.turnkey_read_failed"
        );
        await audit(request, {
          appId,
          userId,
          eventType: "recovery_email.confirm_verify",
          entityId: challenge.id,
          payloadJson: { reason: "turnkey_read_failed", emailHash: challenge.email_hash },
          outcome: "failed"
        });
        return reply.internalServerError("Could not finish confirming this email");
      }

      if (turnkeyShowsEmail(targets, email)) {
        const result = await activateIfTurnkeyShows({
          request,
          appId,
          userId,
          email,
          challengeId: challenge.id,
          emailHash: challenge.email_hash,
          activityId,
          rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID
        });
        if (result === "activated") {
          return { verified: true, recoveryEmailMasked: maskEmail(email) };
        }
        if (result === "mismatch") {
          // Read-back raced with a change. Fall through to the user stamp path.
        } else {
          return reply.conflict("This email could not be confirmed for this account");
        }
      }

      if (!verificationToken) {
        return reply.gone("Challenge already used or expired");
      }

      return {
        verified: false,
        recoveryEmailMasked: maskEmail(email),
        needsTurnkeyUpdate: true,
        verificationToken,
        challengeId: challenge.id,
        turnkeyUpdates: targets
          .filter((target) => (target.userEmail ?? "").trim().toLowerCase() !== email)
          .map((target) => ({
            organizationId: target.organizationId,
            userId: target.userId,
            userEmail: email
          }))
      };
    }
  );

  server.post(
    "/recovery/email/confirm/complete",
    {
      preHandler: [server.requireSession],
      schema: {
        summary: "Finish confirming a recovery email after Turnkey shows the address",
        tags: ["recovery"],
        body: CompleteBody,
        response: { 200: VerifyResponse }
      }
    },
    async (request, reply) => {
      const session = request.session;
      if (!session) return reply.unauthorized("Missing session");
      const { appId, userId } = session;
      const body = request.body as typeof CompleteBody.static;

      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getConfirmation(client, { appId, id: body.challengeId })
      );
      if (!challenge || challenge.user_id !== userId) {
        return reply.notFound("Unknown challenge");
      }
      if (challenge.status === "consumed") {
        const state = await withDbTransaction(getDbPool(), (client) =>
          getRecoveryEmailState(client, { appId, userId })
        );
        if (state?.recovery_email && hashEmailForRateLimit(state.recovery_email) === challenge.email_hash) {
          return { verified: true, recoveryEmailMasked: maskEmail(state.recovery_email) };
        }
        return reply.gone("Challenge already used or expired");
      }
      if (challenge.status !== "proved") {
        return reply.gone("Challenge already used or expired");
      }
      if (new Date(challenge.expires_at).getTime() <= Date.now()) {
        await withDbTransaction(getDbPool(), (client) =>
          markConfirmationStatus(client, { appId, id: challenge.id, status: "expired" })
        );
        return reply.gone("Challenge expired");
      }

      const state = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryEmailState(client, { appId, userId })
      );
      const pending = state?.recovery_email_pending ?? null;
      const active = state?.recovery_email ?? null;
      const email = (pending ?? active ?? "").trim().toLowerCase();
      if (!email || hashEmailForRateLimit(email) !== challenge.email_hash) {
        return reply.badRequest("That code does not match the address waiting to be confirmed");
      }

      let result: "activated" | "mismatch" | "conflict";
      try {
        result = await activateIfTurnkeyShows({
          request,
          appId,
          userId,
          email,
          challengeId: challenge.id,
          emailHash: challenge.email_hash,
          activityId: null,
          rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID
        });
      } catch (err) {
        request.log.warn(
          { appId, userId, emailHash: challenge.email_hash, err: turnkeyErrorText(err) },
          "recovery_email.confirm_complete.turnkey_read_failed"
        );
        return reply.internalServerError("Could not finish confirming this email");
      }

      if (result === "mismatch") {
        return reply.conflict("Turnkey does not show this address yet");
      }
      if (result !== "activated") {
        return reply.conflict("This email could not be confirmed for this account");
      }
      return { verified: true, recoveryEmailMasked: maskEmail(email) };
    }
  );

  server.post(
    "/recovery/email/confirm/cancel",
    {
      preHandler: [server.requireSession],
      schema: {
        summary: "Cancel a pending recovery email and keep the current address",
        tags: ["recovery"],
        response: { 200: StatusResponse }
      }
    },
    async (request, reply) => {
      const session = request.session;
      if (!session) return reply.unauthorized("Missing session");
      await withDbTransaction(getDbPool(), async (client) => {
        await clearPendingRecoveryEmail(client, { appId: session.appId, userId: session.userId });
        await expireOpenConfirmationsForUser(client, { appId: session.appId, userId: session.userId });
      });
      await audit(request, {
        appId: session.appId,
        userId: session.userId,
        eventType: "recovery_email.confirm_cancel",
        entityId: null,
        payloadJson: {},
        outcome: "succeeded"
      });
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
        pendingEmailMasked: null,
        verified,
        needsConfirmation
      };
    }
  );
}
