/**
 * Encrypted email unlock / recovery.
 *
 *   POST /recovery/email/v2/start
 *     same body as /recovery/email/start
 *     INIT_OTP_V3 under the parent org (top-level appName)
 *     -> { emailMasked, expiresAt, otpEncryptionTargetBundle }
 *
 *   POST /recovery/email/v2/verify
 *     { challengeId, candidateToken, encryptedOtpBundle, externalUserId? }
 *     VERIFY_OTP_V2. The Hub never sees the code.
 *     -> { verificationToken, organizationId, ... } and no credentialBundle
 *
 *   POST /recovery/email/v2/session
 *     { challengeId, candidateToken, verificationToken, publicKey,
 *       clientSignature, expirationSeconds? }
 *     OTP_LOGIN_V2 on the candidate's sub-org
 *     -> { session, ... } and no credentialBundle
 *
 * clientSignature covers the verification token id, which exists only
 * after VERIFY_OTP_V2, so login is its own call. The same attempt must
 * not be finished with the legacy OTP_AUTH route, and a legacy
 * INIT_OTP_AUTH id must not be finished here.
 *
 * The candidate was chosen at /init with resolveExistingSignInWallet.
 * Login targets that sub-org; verify does not look the wallet up again.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { timingSafeEqual } from "node:crypto";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import { getUserByExternalId } from "../db/apps.js";
import { markActiveRecoveryEmailVerified } from "../db/recoveryEmail.js";
import {
  getRecoveryChallenge,
  getRecoveryChallengeForUpdate,
  hashEmailForRateLimit,
  incrementRecoveryAttemptIfUnderCap,
  markRecoveryChallengeStatus,
  maskEmail,
  otpUserIdentifier,
  updateRecoveryChallengeCandidates,
  type RecoveryCandidate,
  type RecoveryChallengeRow
} from "../db/recovery.js";
import { getTurnkeyClient } from "../turnkey/store.js";
import { turnkeyErrorText } from "../turnkey/clientError.js";
import { auditEvent } from "../audit/audit.js";
import { initOtpEmailParams, readOtpVerification } from "./recoverySignin.js";
import {
  classifyRecoveryChallengeAvailability,
  fingerprintOtpId,
  getOtpAgeMs,
  getOtpStartCount,
  recordOtpStart,
  recoveryOtpLogFields,
  shouldThrottleResend
} from "../recovery/otpObservability.js";
import { isReviewChallengeId } from "../recovery/reviewLogin.js";

const VERIFICATION_TOKEN_TTL_SECONDS = "300";
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60;
const MIN_SESSION_TTL_SECONDS = 60;
const MAX_SESSION_TTL_SECONDS = 24 * 60 * 60;

export type RecoveryEmailV2Options = {
  maxVerifyAttempts: number;
  maxOtpSends: number;
  resendCooldownMs: number;
  /** INIT_OTP_V3 code lifetime, in seconds. Matches the challenge TTL. */
  otpTtlSeconds: number;
  otpEmail: () => Record<string, unknown> | undefined;
};

// recovery_challenges.id is a Postgres uuid. Review login stays on the
// legacy routes, so a non-UUID (including chal_review_*) 400s here
// instead of a 22P02 500.
const ChallengeId = Type.String({ format: "uuid" });

const StartBody = Type.Object({
  challengeId: ChallengeId,
  candidateToken: Type.String({ minLength: 1 }),
  email: Type.String({ format: "email" })
});

const StartResponse = Type.Object({
  emailMasked: Type.String(),
  expiresAt: Type.String(),
  otpEncryptionTargetBundle: Type.String()
});

const VerifyBody = Type.Object({
  challengeId: ChallengeId,
  candidateToken: Type.String({ minLength: 1 }),
  encryptedOtpBundle: Type.String({ minLength: 1 }),
  externalUserId: Type.Optional(Type.String({ minLength: 1 }))
});

const WalletFields = {
  organizationId: Type.String(),
  rootUserId: Type.Union([Type.String(), Type.Null()]),
  walletId: Type.Union([Type.String(), Type.Null()]),
  resourceId: Type.String(),
  defaultAddress: Type.Union([Type.String(), Type.Null()]),
  defaultPublicKeyHex: Type.Union([Type.String(), Type.Null()]),
  externalUserId: Type.Union([Type.String(), Type.Null()]),
  authMethod: Type.Union([Type.Literal("passkey"), Type.Literal("email")])
};

const VerifyResponse = Type.Object({
  verificationToken: Type.String(),
  ...WalletFields
});

const ClientSignature = Type.Object({
  scheme: Type.Literal("CLIENT_SIGNATURE_SCHEME_API_P256"),
  publicKey: Type.String({ minLength: 1 }),
  message: Type.String({ minLength: 1 }),
  signature: Type.String({ minLength: 1 })
});

const SessionBody = Type.Object({
  challengeId: ChallengeId,
  candidateToken: Type.String({ minLength: 1 }),
  verificationToken: Type.String({ minLength: 1 }),
  publicKey: Type.String({ minLength: 1 }),
  clientSignature: ClientSignature,
  expirationSeconds: Type.Optional(Type.Integer({ minimum: MIN_SESSION_TTL_SECONDS, maximum: MAX_SESSION_TTL_SECONDS }))
});

const SessionResponse = Type.Object({
  session: Type.String(),
  expiresInSeconds: Type.Integer(),
  ...WalletFields
});

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function sessionTtl(requested: number | undefined): number {
  if (requested === undefined) return DEFAULT_SESSION_TTL_SECONDS;
  return requested;
}

function walletPayload(candidate: RecoveryCandidate) {
  return {
    organizationId: candidate.organizationId,
    rootUserId: candidate.rootUserId,
    walletId: candidate.walletId,
    resourceId: candidate.resourceId,
    defaultAddress: candidate.defaultAddress,
    defaultPublicKeyHex: candidate.defaultPublicKeyHex,
    externalUserId: candidate.externalUserId,
    authMethod: candidate.authMethod
  };
}

type AuditOutcome = "succeeded" | "failed" | "requested";

function appIdOf(request: FastifyRequest): string | undefined {
  return (request as { app?: { appId?: string } }).app?.appId;
}

export function registerRecoveryEmailV2Routes(server: FastifyInstance, options: RecoveryEmailV2Options) {
  const audit = (
    request: FastifyRequest,
    params: {
      appId: string;
      eventType: string;
      entityId: string;
      userId: string | null;
      outcome: AuditOutcome;
      payloadJson: object;
      turnkeyActivityId?: string | null;
    }
  ) =>
    withDbTransaction(getDbPool(), (client) =>
      auditEvent({
        client,
        appId: params.appId,
        requestId: request.id,
        userId: params.userId,
        eventType: params.eventType,
        entityType: "recovery_challenge",
        entityId: params.entityId,
        turnkeyActivityId: params.turnkeyActivityId ?? null,
        turnkeyRequestId: null,
        payloadJson: { flow: "encrypted_v3", ...params.payloadJson },
        outcome: params.outcome === "requested" ? "requested" : params.outcome
      })
    );

  server.post(
    "/recovery/email/v2/start",
    {
      schema: {
        summary:
          "Start encrypted email OTP (INIT_OTP_V3) for one selected recovery candidate",
        tags: ["recovery"],
        body: StartBody,
        response: { 200: StartResponse }
      }
    },
    async (request, reply) => {
      const appId = appIdOf(request);
      if (!appId) return reply.unauthorized("Missing app context");
      const body = request.body as typeof StartBody.static;
      const email = body.email.trim();

      // Review login still hands out a legacy credential bundle. It is
      // not an INIT_OTP_V3 attempt and must not be mixed into this path.
      if (isReviewChallengeId(body.challengeId)) {
        return reply.badRequest("Review login uses the legacy recovery endpoints");
      }

      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryChallenge(client, { appId, id: body.challengeId })
      );
      const loaded = await rejectUnlessStartable(request, reply, appId, body.challengeId, challenge, "recovery.otp_start");
      if (!loaded) return;
      const emailMismatch = !safeEqualHex(hashEmailForRateLimit(email), loaded.email_hash);
      if (emailMismatch) {
        request.log.warn({ appId, challengeId: loaded.id, flow: "encrypted_v3" }, "recovery.start.email_mismatch");
        await audit(request, {
          appId,
          eventType: "recovery.otp_start",
          entityId: loaded.id,
          userId: null,
          outcome: "failed",
          payloadJson: { reason: "email_mismatch" }
        });
        return reply.badRequest("Recovery email does not match this challenge");
      }

      const candidateIndex = loaded.candidates.findIndex((c) => c.candidateToken === body.candidateToken);
      if (candidateIndex < 0) {
        request.log.warn({ appId, challengeId: loaded.id, flow: "encrypted_v3" }, "recovery.start.unknown_candidate");
        await audit(request, {
          appId,
          eventType: "recovery.otp_start",
          entityId: loaded.id,
          userId: null,
          outcome: "failed",
          payloadJson: { reason: "unknown_candidate" }
        });
        return reply.badRequest("Unknown candidateToken");
      }
      const candidate = loaded.candidates[candidateIndex]!;
      if (!candidate.rootUserId) {
        request.log.warn(
          { appId, challengeId: loaded.id, flow: "encrypted_v3", ...recoveryOtpLogFields(candidate) },
          "recovery.start.missing_root_user_id"
        );
        return reply.badRequest("Selected wallet cannot receive OTP recovery");
      }

      const startRequestedAtMs = Date.now();
      const previousOtpAgeMs = getOtpAgeMs(candidate, startRequestedAtMs);
      const previousOtpStartCount = getOtpStartCount(candidate);
      const isResend = Boolean(candidate.otpId);
      request.log.info(
        {
          appId,
          challengeId: loaded.id,
          flow: "encrypted_v3",
          ...recoveryOtpLogFields(candidate, startRequestedAtMs),
          isResend,
          previousOtpAgeMs,
          nextOtpStartCount: previousOtpStartCount + 1
        },
        "recovery.otp_start.requested"
      );

      if (isResend) {
        const throttle = shouldThrottleResend(previousOtpAgeMs, previousOtpStartCount, {
          cooldownMs: options.resendCooldownMs,
          maxSends: options.maxOtpSends
        });
        if (throttle.throttled) {
          const reason = throttle.reason === "max_sends" ? "max_sends_exceeded" : "resend_cooldown";
          request.log.warn(
            {
              appId,
              challengeId: loaded.id,
              flow: "encrypted_v3",
              ...recoveryOtpLogFields(candidate, startRequestedAtMs),
              isResend,
              previousOtpAgeMs,
              reason
            },
            `recovery.start.${reason}`
          );
          await audit(request, {
            appId,
            eventType: "recovery.otp_start",
            entityId: loaded.id,
            userId: candidate.userId,
            outcome: "failed",
            payloadJson: { reason, candidateResourceId: candidate.resourceId, isResend, otpStartCount: previousOtpStartCount }
          });
          return reply.tooManyRequests("Please wait before requesting another verification code");
        }
      }

      let emailParams: ReturnType<typeof initOtpEmailParams>;
      try {
        emailParams = initOtpEmailParams(options.otpEmail());
      } catch (err) {
        request.log.warn(
          { appId, challengeId: loaded.id, flow: "encrypted_v3", err: turnkeyErrorText(err, email) },
          "recovery.start.otp_failed"
        );
        return reply.internalServerError("Failed to send verification code");
      }

      try {
        const otp = await getTurnkeyClient().initOtp({
          contact: email,
          userIdentifier: otpUserIdentifier(appId, email),
          expirationSeconds: String(options.otpTtlSeconds),
          ...emailParams
        });
        const updated = await withDbTransaction(getDbPool(), async (client) => {
          const locked = await getRecoveryChallengeForUpdate(client, { appId, id: loaded.id });
          const lockedCandidates = locked?.candidates ?? loaded.candidates;
          const lockedIndex = lockedCandidates.findIndex((c) => c.candidateToken === body.candidateToken);
          const base = lockedIndex >= 0 ? lockedCandidates[lockedIndex]! : candidate;
          const next = recordOtpStart(base, { otpId: otp.otpId, otpFlow: "encrypted_v3" });
          const candidates = lockedCandidates.map((c, i) => (i === lockedIndex ? next : c));
          await updateRecoveryChallengeCandidates(client, { id: loaded.id, candidates });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: loaded.id,
            turnkeyActivityId: otp.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              flow: "encrypted_v3",
              candidateResourceId: candidate.resourceId,
              isResend,
              otpStartCount: next.otpStartCount
            },
            outcome: "succeeded"
          });
          return next;
        });
        request.log.info(
          {
            appId,
            challengeId: loaded.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(updated),
            isResend,
            previousOtpAgeMs,
            ...(isResend ? { previousOtpIdHash: fingerprintOtpId(candidate.otpId) } : {}),
            turnkeyActivityId: otp.activityId
          },
          "recovery.otp_start.succeeded"
        );
        return {
          emailMasked: maskEmail(email),
          expiresAt: loaded.expires_at,
          otpEncryptionTargetBundle: otp.otpEncryptionTargetBundle
        };
      } catch (err) {
        request.log.warn(
          {
            appId,
            challengeId: loaded.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(candidate, startRequestedAtMs),
            isResend,
            err: turnkeyErrorText(err, email)
          },
          "recovery.start.otp_failed"
        );
        await audit(request, {
          appId,
          eventType: "recovery.otp_start",
          entityId: loaded.id,
          userId: candidate.userId,
          outcome: "failed",
          payloadJson: {
            candidateResourceId: candidate.resourceId,
            isResend,
            otpStartCount: previousOtpStartCount,
            error: turnkeyErrorText(err, email)
          }
        });
        return reply.internalServerError("Failed to send verification code");
      }
    }
  );

  server.post(
    "/recovery/email/v2/verify",
    {
      schema: {
        summary:
          "Verify an encrypted email OTP (VERIFY_OTP_V2). Returns a verification token, not a credential bundle",
        tags: ["recovery"],
        body: VerifyBody,
        response: { 200: VerifyResponse }
      }
    },
    async (request, reply) => {
      const appId = appIdOf(request);
      if (!appId) return reply.unauthorized("Missing app context");
      const body = request.body as typeof VerifyBody.static;
      if (isReviewChallengeId(body.challengeId)) {
        return reply.badRequest("Review login uses the legacy recovery endpoints");
      }

      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryChallenge(client, { appId, id: body.challengeId })
      );
      const loaded = await rejectUnlessVerifiable(request, reply, appId, body.challengeId, challenge, options.maxVerifyAttempts);
      if (!loaded) return;

      const candidate = loaded.candidates.find((c) => c.candidateToken === body.candidateToken);
      if (!candidate) {
        request.log.warn({ appId, challengeId: loaded.id, flow: "encrypted_v3" }, "recovery.verify.unknown_candidate");
        await audit(request, {
          appId,
          eventType: "recovery.verify",
          entityId: loaded.id,
          userId: null,
          outcome: "failed",
          payloadJson: { reason: "unknown_candidate" }
        });
        return reply.badRequest("Unknown candidateToken");
      }
      if (!candidate.otpId || candidate.otpFlow !== "encrypted_v3") {
        const reason = candidate.otpId ? "legacy_otp_flow" : "no_otp_started";
        request.log.warn(
          { appId, challengeId: loaded.id, flow: "encrypted_v3", ...recoveryOtpLogFields(candidate), reason },
          reason === "no_otp_started" ? "recovery.verify.no_otp_started" : "recovery.verify.legacy_flow_mismatch"
        );
        await audit(request, {
          appId,
          eventType: "recovery.verify",
          entityId: loaded.id,
          userId: candidate.userId,
          outcome: "failed",
          payloadJson: { reason, candidateResourceId: candidate.resourceId }
        });
        return reply.badRequest(
          candidate.otpId
            ? "This code was sent by the legacy recovery flow"
            : "Verification code has not been sent for this wallet"
        );
      }
      if (body.externalUserId && candidate.externalUserId && body.externalUserId !== candidate.externalUserId) {
        request.log.warn(
          { appId, challengeId: loaded.id, flow: "encrypted_v3", ...recoveryOtpLogFields(candidate) },
          "recovery.verify.external_user_mismatch"
        );
        await audit(request, {
          appId,
          eventType: "recovery.verify",
          entityId: loaded.id,
          userId: candidate.userId,
          outcome: "failed",
          payloadJson: { reason: "external_user_mismatch", candidateResourceId: candidate.resourceId }
        });
        return reply.badRequest("externalUserId does not match candidate");
      }

      const verifyRequestedAtMs = Date.now();
      const verifyAttempt = loaded.attempts + 1;
      request.log.info(
        {
          appId,
          challengeId: loaded.id,
          flow: "encrypted_v3",
          ...recoveryOtpLogFields(candidate, verifyRequestedAtMs),
          attempt: verifyAttempt,
          hasExternalUserId: Boolean(body.externalUserId)
        },
        "recovery.verify.requested"
      );

      const attemptRow = await withDbTransaction(getDbPool(), async (client) => {
        const incremented = await incrementRecoveryAttemptIfUnderCap(client, {
          id: loaded.id,
          appId,
          maxAttempts: options.maxVerifyAttempts
        });
        if (!incremented) return null;
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId: candidate.userId,
          eventType: "recovery.verify",
          entityType: "recovery_challenge",
          entityId: loaded.id,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            flow: "encrypted_v3",
            candidateResourceId: candidate.resourceId,
            attempt: incremented.attempts,
            otpStartCount: getOtpStartCount(candidate)
          },
          outcome: "requested"
        });
        return incremented;
      });
      if (!attemptRow) {
        request.log.warn(
          {
            appId,
            challengeId: loaded.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(candidate),
            attempt: verifyAttempt,
            maxAttempts: options.maxVerifyAttempts
          },
          "recovery.verify.attempts_exceeded_atomic"
        );
        await withDbTransaction(getDbPool(), async (client) => {
          await markRecoveryChallengeStatus(client, { id: loaded.id, status: "failed" });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: loaded.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              flow: "encrypted_v3",
              reason: "attempts_exceeded_atomic",
              candidateResourceId: candidate.resourceId,
              attempt: verifyAttempt,
              maxAttempts: options.maxVerifyAttempts
            },
            outcome: "failed"
          });
        });
        return reply.tooManyRequests("Too many verification attempts");
      }

      const latest = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryChallenge(client, { appId, id: loaded.id })
      );
      const latestCandidate =
        latest?.candidates.find((c) => c.candidateToken === body.candidateToken) ?? candidate;
      if (latestCandidate.otpFlow !== "encrypted_v3" || !latestCandidate.otpId) {
        return reply.badRequest("This code was sent by the legacy recovery flow");
      }

      try {
        const verified = await getTurnkeyClient().verifyOtp({
          otpId: latestCandidate.otpId,
          encryptedOtpBundle: body.encryptedOtpBundle,
          expirationSeconds: VERIFICATION_TOKEN_TTL_SECONDS
        });
        const verification = readOtpVerification(verified.verificationToken);
        if (hashEmailForRateLimit(verification.contact) !== loaded.email_hash) {
          throw new Error("Turnkey verified a different email than this challenge was sent to");
        }
        if (body.externalUserId) {
          const user = await withDbTransaction(getDbPool(), (client) =>
            getUserByExternalId(client, { appId, externalUserId: body.externalUserId! })
          );
          if (!user) throw new Error("Bound externalUserId no longer exists");
        }

        await withDbTransaction(getDbPool(), async (client) => {
          const locked = await getRecoveryChallengeForUpdate(client, { appId, id: loaded.id });
          const candidates = (locked?.candidates ?? loaded.candidates).map((c) =>
            c.candidateToken === body.candidateToken
              ? { ...c, verificationTokenId: verification.tokenId }
              : c
          );
          await updateRecoveryChallengeCandidates(client, { id: loaded.id, candidates });
          await markRecoveryChallengeStatus(client, {
            id: loaded.id,
            status: "consumed",
            expiresAt: new Date(verification.expiresAtMs)
          });
          await markActiveRecoveryEmailVerified(client, {
            appId,
            userId: candidate.userId,
            emailHash: loaded.email_hash,
            hashEmail: hashEmailForRateLimit
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: loaded.id,
            turnkeyActivityId: verified.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              flow: "encrypted_v3",
              candidateResourceId: candidate.resourceId,
              attempt: verifyAttempt,
              otpStartCount: getOtpStartCount(candidate)
            },
            outcome: "succeeded"
          });
        });

        request.log.info(
          {
            appId,
            challengeId: loaded.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(latestCandidate),
            attempt: verifyAttempt,
            turnkeyActivityId: verified.activityId,
            ...(fingerprintOtpId(latestCandidate.otpId) !== fingerprintOtpId(candidate.otpId)
              ? { otpIdHashDrift: true }
              : {})
          },
          "recovery.verify.succeeded"
        );
        return { verificationToken: verified.verificationToken, ...walletPayload(latestCandidate) };
      } catch (err) {
        const text = turnkeyErrorText(err);
        await audit(request, {
          appId,
          eventType: "recovery.verify",
          entityId: loaded.id,
          userId: candidate.userId,
          outcome: "failed",
          payloadJson: {
            candidateResourceId: candidate.resourceId,
            attempt: verifyAttempt,
            otpStartCount: getOtpStartCount(candidate),
            error: text
          }
        });
        request.log.warn(
          {
            appId,
            challengeId: loaded.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(latestCandidate),
            attempt: verifyAttempt,
            err: text
          },
          "recovery.verify.failed"
        );
        return reply.unauthorized("Invalid or expired code");
      }
    }
  );

  server.post(
    "/recovery/email/v2/session",
    {
      schema: {
        summary:
          "Open an OTP_LOGIN_V2 session for the candidate verified by /recovery/email/v2/verify",
        tags: ["recovery"],
        body: SessionBody,
        response: { 200: SessionResponse }
      }
    },
    async (request, reply) => {
      const appId = appIdOf(request);
      if (!appId) return reply.unauthorized("Missing app context");
      const body = request.body as typeof SessionBody.static;
      const challenge = await withDbTransaction(getDbPool(), (client) =>
        getRecoveryChallenge(client, { appId, id: body.challengeId })
      );
      if (!challenge || challenge.status !== "consumed" || !(Date.parse(challenge.expires_at) > Date.now())) {
        return reply.unauthorized("Sign-in expired; request a new code");
      }
      const candidate = challenge.candidates.find((c) => c.candidateToken === body.candidateToken);
      if (!candidate || candidate.otpFlow !== "encrypted_v3") {
        return reply.unauthorized("Sign-in expired; request a new code");
      }
      if (body.publicKey.toLowerCase() !== body.clientSignature.publicKey.toLowerCase()) {
        return reply.unauthorized("Invalid verification");
      }
      let presented;
      try {
        presented = readOtpVerification(body.verificationToken);
      } catch {
        return reply.unauthorized("Invalid verification");
      }
      if (
        hashEmailForRateLimit(presented.contact) !== challenge.email_hash ||
        presented.tokenId !== candidate.verificationTokenId ||
        (presented.publicKey !== null && presented.publicKey.toLowerCase() !== body.publicKey.toLowerCase()) ||
        presented.expiresAtMs <= Date.now()
      ) {
        return reply.unauthorized("Invalid verification");
      }

      const ttl = sessionTtl(body.expirationSeconds);
      try {
        const login = await getTurnkeyClient().otpLogin({
          organizationId: candidate.organizationId,
          verificationToken: body.verificationToken,
          publicKey: body.publicKey,
          clientSignature: body.clientSignature,
          expirationSeconds: String(ttl)
        });
        await audit(request, {
          appId,
          eventType: "recovery.otp_login",
          entityId: challenge.id,
          userId: candidate.userId,
          outcome: "succeeded",
          turnkeyActivityId: login.activityId,
          payloadJson: { candidateResourceId: candidate.resourceId }
        });
        request.log.info(
          {
            appId,
            challengeId: challenge.id,
            flow: "encrypted_v3",
            ...recoveryOtpLogFields(candidate),
            turnkeyActivityId: login.activityId
          },
          "recovery.otp_login.succeeded"
        );
        return { session: login.session, expiresInSeconds: ttl, ...walletPayload(candidate) };
      } catch (err) {
        request.log.warn(
          { appId, challengeId: challenge.id, flow: "encrypted_v3", err: turnkeyErrorText(err) },
          "recovery.otp_login.rejected"
        );
        await audit(request, {
          appId,
          eventType: "recovery.otp_login",
          entityId: challenge.id,
          userId: candidate.userId,
          outcome: "failed",
          payloadJson: { candidateResourceId: candidate.resourceId, reason: "login_rejected" }
        });
        return reply.unauthorized("Invalid verification");
      }
    }
  );
}

async function rejectUnlessStartable(
  request: FastifyRequest,
  reply: FastifyReply,
  appId: string,
  challengeId: string,
  challenge: RecoveryChallengeRow | null,
  eventType: string
): Promise<RecoveryChallengeRow | null> {
  if (!challenge) {
    request.log.warn({ appId, challengeId, flow: "encrypted_v3" }, "recovery.start.unknown_challenge");
    await withDbTransaction(getDbPool(), (client) =>
      auditEvent({
        client,
        appId,
        requestId: request.id,
        userId: null,
        eventType,
        entityType: "recovery_challenge",
        entityId: challengeId,
        turnkeyActivityId: null,
        turnkeyRequestId: null,
        payloadJson: { flow: "encrypted_v3", reason: "unknown_challenge" },
        outcome: "failed"
      })
    );
    reply.notFound("Unknown challenge");
    return null;
  }
  const availability = classifyRecoveryChallengeAvailability(challenge);
  if (availability === "not_pending") {
    request.log.warn(
      { appId, challengeId: challenge.id, status: challenge.status, flow: "encrypted_v3" },
      "recovery.start.not_pending"
    );
    reply.gone("Challenge already consumed or expired");
    return null;
  }
  if (availability === "expired") {
    request.log.warn({ appId, challengeId: challenge.id, flow: "encrypted_v3" }, "recovery.start.expired");
    await withDbTransaction(getDbPool(), (client) =>
      markRecoveryChallengeStatus(client, { id: challenge.id, status: "expired" })
    );
    reply.gone("Challenge expired");
    return null;
  }
  return challenge;
}

async function rejectUnlessVerifiable(
  request: FastifyRequest,
  reply: FastifyReply,
  appId: string,
  challengeId: string,
  challenge: RecoveryChallengeRow | null,
  maxAttempts: number
): Promise<RecoveryChallengeRow | null> {
  if (!challenge) {
    request.log.warn({ appId, challengeId, flow: "encrypted_v3" }, "recovery.verify.unknown_challenge");
    reply.notFound("Unknown challenge");
    return null;
  }
  const availability = classifyRecoveryChallengeAvailability(challenge);
  if (availability === "not_pending") {
    request.log.warn(
      { appId, challengeId: challenge.id, status: challenge.status, flow: "encrypted_v3" },
      "recovery.verify.not_pending"
    );
    reply.gone("Challenge already consumed or expired");
    return null;
  }
  if (availability === "expired") {
    request.log.warn({ appId, challengeId: challenge.id, flow: "encrypted_v3" }, "recovery.verify.expired");
    await withDbTransaction(getDbPool(), (client) =>
      markRecoveryChallengeStatus(client, { id: challenge.id, status: "expired" })
    );
    reply.gone("Challenge expired");
    return null;
  }
  if (challenge.attempts >= maxAttempts) {
    request.log.warn(
      { appId, challengeId: challenge.id, attempts: challenge.attempts, maxAttempts, flow: "encrypted_v3" },
      "recovery.verify.attempts_exceeded"
    );
    await withDbTransaction(getDbPool(), (client) =>
      markRecoveryChallengeStatus(client, { id: challenge.id, status: "failed" })
    );
    reply.tooManyRequests("Too many verification attempts");
    return null;
  }
  return challenge;
}
