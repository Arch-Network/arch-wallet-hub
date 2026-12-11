/**
 * Email OTP recovery routes.
 *
 * Used in three situations:
 *
 *   1. Passkey wallet, lost device:
 *      the user has the recovery email but not the authenticator;
 *      the verify response returns a recovered API key, which the
 *      client uses to mint a fresh WebAuthn credential and attach
 *      it to the sub-org's root user.
 *
 *   2. Email wallet, fresh device:
 *      the user has the recovery email and no signing material at
 *      all; the recovered API key boots an IndexedDB session via
 *      STAMP_LOGIN so the new device can sign.
 *
 *   3. Either wallet type, accidental data clear:
 *      same OTP flow re-bootstraps the session on the same device.
 *
 * Flow overview:
 *
 *   POST /recovery/email/init  { email }
 *     ├─ rate-limit by sha256(email) (10 inits / hour / app)
 *     ├─ findUsersByRecoveryEmail; for each user, list their
 *     │  sub-org turnkey_resources (parent-org rows filtered as a
 *     │  defence-in-depth check against legacy data)
 *     ├─ also include the wallet resolveExistingSignInWallet would
 *     │  open (verified_email pin, verified person, verified identity,
 *     │  then recovery_email). Email unlock calls /init, including for
 *     │  a Google wallet later signed in by email.
 *     ├─ persist a recovery_challenges row with all candidates
 *     └─ returns { challengeId, candidates: [...masked + authMethod...],
 *                  emailMasked, expiresAt }
 *
 *   POST /recovery/email/start  { challengeId, candidateToken, email }
 *     ├─ @deprecated Legacy INIT_OTP_AUTH. External clients (arch_wallet,
 *     │  arch-prime) still call this. New clients use /v2/start.
 *     ├─ resolve candidate selected by the user
 *     ├─ call Turnkey INIT_OTP_AUTH for that sub-org only
 *     ├─ persist otpId on that candidate
 *     └─ returns { emailMasked, expiresAt }
 *
 *   POST /recovery/email/v2/start | /v2/verify | /v2/session
 *     Encrypted replacement: INIT_OTP_V3, VERIFY_OTP_V2, OTP_LOGIN_V2.
 *     See recoveryEmailV2.ts. Do not finish a /start otpId on /v2/verify.
 *
 *   POST /recovery/email/verify
 *     { challengeId, candidateToken, code, ephemeralPublicKey,
 *       externalUserId? }
 *     ├─ load challenge, validate not expired, attempts < 5
 *     ├─ resolve candidate by candidateToken
 *     ├─ call Turnkey OTP_AUTH(otpId, code, targetPublicKey) ->
 *     │  returns HPKE-encrypted credentialBundle
 *     ├─ mark challenge consumed
 *     └─ return { credentialBundle, organizationId, walletId,
 *                  resourceId, defaultAddress, defaultPublicKeyHex,
 *                  externalUserId, authMethod, expiresInSeconds }
 *
 * Security posture:
 *
 *   - Anti-enumeration: an `email` that matches zero users still
 *     gets a 200 response with an empty `candidates` array, no
 *     OTP sent. UI copy must read "If a wallet exists for this
 *     email, you'll receive a code" so the no-arrival case looks
 *     identical to a hit.
 *
 *   - Rate limits: 3 inits / email / hour, 5 verify attempts /
 *     challenge, 10-minute OTP TTL. (Hard-coded; flag-driven later.)
 *
 *   - The Hub never touches the user's signing keys at any point.
 *     `credentialBundle` is HPKE-encrypted to the client-supplied
 *     `ephemeralPublicKey`; the Hub cannot decrypt it. The Hub
 *     ALSO never sees the recovery API key itself -- only the
 *     ciphertext goes through.
 */

import type { FastifyPluginAsync } from "fastify";
import { Type } from "@sinclair/typebox";
import { timingSafeEqual } from "node:crypto";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import { findUsersByRecoveryEmail, getUserByExternalId } from "../db/apps.js";
import { setDefaultRateLimitGroup } from "../plugins/rateLimit.js";
import { registerEmailSigninRoutes } from "./recoverySignin.js";
import { registerRecoveryEmailV2Routes } from "./recoveryEmailV2.js";
import { listTurnkeyResourcesForUserForApp, type TurnkeyResourceRow } from "../db/queries.js";
import { resolveExistingSignInWallet } from "../recovery/signInWallet.js";
import {
  computeCandidateToken,
  countRecentChallenges,
  getRecoveryChallenge,
  getRecoveryChallengeForUpdate,
  hashEmailForRateLimit,
  incrementRecoveryAttemptIfUnderCap,
  insertRecoveryChallenge,
  markRecoveryChallengeStatus,
  maskAddress,
  maskEmail,
  otpUserIdentifier,
  updateRecoveryChallengeCandidates,
  type RecoveryCandidate
} from "../db/recovery.js";
import { getTurnkeyClient } from "../turnkey/store.js";
import { turnkeyErrorText } from "../turnkey/clientError.js";
import { auditEvent } from "../audit/audit.js";
import {
  buildReviewInitResponse,
  buildReviewVerifyResponse,
  getReviewLoginConfig,
  isReviewChallengeId,
  isReviewEmail,
  reviewCandidateTokenMatches,
  reviewOtpMatches
} from "../recovery/reviewLogin.js";
import {
  classifyRecoveryChallengeAvailability,
  fingerprintOtpId,
  getOtpAgeMs,
  getOtpStartCount,
  recordOtpStart,
  recoveryOtpLogFields,
  shouldThrottleResend
} from "../recovery/otpObservability.js";

/**
 * Constant-time comparison of two equal-length lowercase hex digests.
 * Returns false on length mismatch instead of throwing.
 */
function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Why a row was not offered as a recovery candidate. Counts only; never ids or emails. */
type CandidateSkipCounts = {
  rootOrg: number;
  oauth: number;
  missingRootUser: number;
  missingUser: number;
};

/**
 * OAuth sub-orgs that sign-in can open bootstrap through the email OTP
 * path (the extension stores them as authMethod "email"). Everything else
 * that is not an email wallet is a passkey, including legacy NULL rows
 * from before migration 011.
 */
function candidateAuthMethod(method: TurnkeyResourceRow["auth_method"]): "passkey" | "email" {
  return method === "email" || method === "oauth" ? "email" : "passkey";
}

function toSourceCandidate(
  row: TurnkeyResourceRow,
  user: { id: string; externalUserId: string | null }
) {
  return {
    resourceId: row.id,
    userId: user.id,
    externalUserId: user.externalUserId,
    organizationId: row.organization_id,
    rootUserId: row.turnkey_root_user_id ?? null,
    walletId: row.wallet_id,
    walletLabel:
      (row.default_address && `Wallet ${row.default_address.slice(-4)}`) ||
      "Arch Wallet",
    defaultAddress: row.default_address,
    defaultPublicKeyHex: row.default_public_key_hex ?? null,
    createdAt: row.created_at,
    authMethod: candidateAuthMethod(row.auth_method)
  };
}

// Bumped from the original 3/hour after early field reports of
// legitimate users (and our own QA) hitting the cap during a single
// debugging session. The Hub's per-sub-org Turnkey OTP cost is
// negligible and the rate-limit shape (empty candidates + 200) is
// preserved for anti-enumeration, so going to 10/hour doesn't widen
// any abuse surface meaningfully. If we see real abuse later we can
// either lower this or switch to a token-bucket with a shorter window.
const RATE_LIMIT_MAX_INITS = 10;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const VERIFY_MAX_ATTEMPTS = 5;
// Resend hardening: a resend mints a NEW Turnkey otpId and supersedes
// the previous one, so a slow-arriving earlier email carries a code that
// no longer verifies. To keep this from spiralling we (a) cap total OTP
// sends per challenge candidate -- initial send plus resends -- and (b)
// require a cooldown between resends to reduce overlapping in-flight
// OTPs. Verify attempts are counted across all sends of a challenge.
const MAX_OTP_SENDS = 5;
const RESEND_COOLDOWN_MS = 30 * 1000; // 30 seconds
const CHALLENGE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RECOVERY_API_KEY_TTL_SECONDS = "86400"; // 24 hours

function buildOtpEmailCustomization(
  config: Record<string, unknown>
): Record<string, unknown> | undefined {
  const customization: Record<string, unknown> = {};
  const rawJson = config.TURNKEY_OTP_EMAIL_CUSTOMIZATION_JSON;
  if (typeof rawJson === "string" && rawJson.trim()) {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("TURNKEY_OTP_EMAIL_CUSTOMIZATION_JSON must be a JSON object");
    }
    Object.assign(customization, parsed);
  }

  // Legacy INIT_OTP_AUTH reads appName from inside emailCustomization.
  // INIT_OTP_V3 does not: initOtpEmailParams lifts it to the top level.
  const envMappings: Array<[string, string]> = [
    ["TURNKEY_OTP_EMAIL_APP_NAME", "appName"],
    ["TURNKEY_OTP_EMAIL_LOGO_URL", "logoUrl"],
    ["TURNKEY_OTP_EMAIL_MAGIC_LINK_TEMPLATE", "magicLinkTemplate"],
    ["TURNKEY_OTP_EMAIL_TEMPLATE_ID", "templateId"],
    ["TURNKEY_OTP_EMAIL_SENDER_NAME", "sendFromEmailName"],
    ["TURNKEY_OTP_EMAIL_SENDER_ADDRESS", "sendFromEmailAddress"],
    ["TURNKEY_OTP_EMAIL_REPLY_TO_ADDRESS", "replyToEmailAddress"]
  ];
  for (const [envKey, turnkeyKey] of envMappings) {
    const value = config[envKey];
    if (typeof value === "string" && value.trim()) {
      customization[turnkeyKey] = value.trim();
    }
  }

  return Object.keys(customization).length ? customization : undefined;
}

const InitBody = Type.Object({
  email: Type.String({ format: "email" })
});

// NB: `defaultAddress` was previously part of this shape; it was
// removed because returning the full address pre-OTP turned the /init
// endpoint into a wallet-enumeration oracle. The unmasked address is
// only revealed in VerifyResponse after a successful OTP_AUTH.
const InitCandidate = Type.Object({
  candidateToken: Type.String(),
  resourceId: Type.Optional(Type.String()),
  walletLabel: Type.String(),
  addressMasked: Type.String(),
  createdAt: Type.String(),
  // Retained for backwards compatibility with already-deployed SDKs;
  // populated as `false` for any sub-org wallet (the only kind that
  // can appear here -- parent-org rows are filtered out upstream).
  isCustodial: Type.Boolean(),
  // New: tells the client whether to drive WebAuthn registration
  // (passkey) or IndexedDB-session bootstrap (email) after verify.
  authMethod: Type.Union([
    Type.Literal("passkey"),
    Type.Literal("email")
  ])
});

const InitResponse = Type.Object({
  challengeId: Type.String(),
  candidates: Type.Array(InitCandidate),
  emailMasked: Type.String(),
  expiresAt: Type.String()
});

// recovery_challenges.id is a Postgres uuid. App-store review login uses a
// synthetic chal_review_<hex> id that is handled before any query
// (reviewLogin.ts). Anything else 400s here instead of a 22P02 500.
const RecoveryChallengeId = Type.Union([
  Type.String({ format: "uuid" }),
  Type.String({ pattern: "^chal_review_[0-9a-f]{32}$" })
]);

const StartBody = Type.Object({
  challengeId: RecoveryChallengeId,
  candidateToken: Type.String({ minLength: 1 }),
  email: Type.String({ format: "email" })
});

const StartResponse = Type.Object({
  emailMasked: Type.String(),
  expiresAt: Type.String()
});

const VerifyBody = Type.Object({
  challengeId: RecoveryChallengeId,
  candidateToken: Type.String({ minLength: 1 }),
  code: Type.String({ minLength: 4 }),
  ephemeralPublicKey: Type.String({ minLength: 1 }),
  externalUserId: Type.Optional(Type.String({ minLength: 1 }))
});

const VerifyResponse = Type.Object({
  credentialBundle: Type.String(),
  organizationId: Type.String(),
  /** Sub-org root user id; client targets this when stamping
   *  CREATE_AUTHENTICATORS with the recovered API key. */
  rootUserId: Type.Union([Type.String(), Type.Null()]),
  walletId: Type.Union([Type.String(), Type.Null()]),
  /** Hub resource primary key. Distinct from `walletId`. */
  resourceId: Type.String(),
  defaultAddress: Type.Union([Type.String(), Type.Null()]),
  defaultPublicKeyHex: Type.Union([Type.String(), Type.Null()]),
  externalUserId: Type.Union([Type.String(), Type.Null()]),
  /**
   * Echoed from the candidate so the client knows whether to mount
   * the verified bundle for a) WebAuthn re-enrollment (passkey
   * wallets) or b) IndexedDB-session bootstrap (email wallets).
   */
  authMethod: Type.Union([
    Type.Literal("passkey"),
    Type.Literal("email")
  ]),
  expiresInSeconds: Type.Integer()
});

export const registerRecoveryRoutes: FastifyPluginAsync = async (server) => {
  setDefaultRateLimitGroup(server, "recovery");

  registerEmailSigninRoutes(server, {
    maxPerWindow: RATE_LIMIT_MAX_INITS,
    windowMs: RATE_LIMIT_WINDOW_MS,
    challengeTtlMs: CHALLENGE_TTL_MS,
    maxVerifyAttempts: VERIFY_MAX_ATTEMPTS,
    otpEmail: () => buildOtpEmailCustomization(server.config)
  });

  registerRecoveryEmailV2Routes(server, {
    maxVerifyAttempts: VERIFY_MAX_ATTEMPTS,
    maxOtpSends: MAX_OTP_SENDS,
    resendCooldownMs: RESEND_COOLDOWN_MS,
    otpTtlSeconds: CHALLENGE_TTL_MS / 1000,
    otpEmail: () => buildOtpEmailCustomization(server.config)
  });

  server.post(
    "/recovery/email/init",
    {
      schema: {
        summary:
          "Begin email-OTP recovery: enumerate candidate sub-org wallets for the email and mint per-sub-org OTPs",
        tags: ["recovery"],
        body: InitBody,
        response: { 200: InitResponse }
      }
    },
    async (request, reply) => {
      const appId = (request as any).app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const db = getDbPool();
      const body = request.body as typeof InitBody.static;
      const email = body.email.trim();

      // App-store review login: the configured test email bypasses the
      // normal candidate lookup + Turnkey OTP and returns a synthetic
      // challenge for the single pre-provisioned dummy mainnet wallet.
      const reviewCfg = getReviewLoginConfig(server.config);
      if (reviewCfg && isReviewEmail(reviewCfg, email)) {
        const response = buildReviewInitResponse(reviewCfg, {
          emailMasked: maskEmail(email),
          ttlMs: CHALLENGE_TTL_MS
        });
        request.log.info(
          { appId, challengeId: response.challengeId },
          "recovery.init.review_login"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.init",
            entityType: "recovery_challenge",
            entityId: response.challengeId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reviewLogin: true, candidateCount: 1 },
            outcome: "succeeded"
          })
        );
        return response;
      }

      const emailHash = hashEmailForRateLimit(email);

      // Hard rate-limit by hashed email. We don't tell the caller they
      // hit the cap -- returning 200 with an empty candidates list is
      // intentional so probing is not informative.
      const recentCount = await withDbTransaction(db, (client) =>
        countRecentChallenges(client, {
          appId,
          emailHash,
          windowMs: RATE_LIMIT_WINDOW_MS
        })
      );

      const rootOrgId = server.config.TURNKEY_ORGANIZATION_ID;
      const expiresIso = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
      const emailMasked = maskEmail(email);

      // Constant-shape "no candidates" reply we return on rate-limit
      // hits, unknown emails, and emails with only custodial wallets.
      const emptyResponse = (challengeId: string) => ({
        challengeId,
        candidates: [],
        emailMasked,
        expiresAt: expiresIso
      });

      if (recentCount >= RATE_LIMIT_MAX_INITS) {
        request.log.warn(
          {
            appId,
            emailHash,
            recentCount,
            limit: RATE_LIMIT_MAX_INITS,
            windowMs: RATE_LIMIT_WINDOW_MS
          },
          "recovery.init.rate_limited"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.init",
            entityType: "recovery_challenge",
            entityId: null,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reason: "rate_limited",
              emailHash,
              recentCount,
              limit: RATE_LIMIT_MAX_INITS,
              windowMs: RATE_LIMIT_WINDOW_MS
            },
            outcome: "failed"
          })
        );
        // Synthesise a non-existent challenge id so the client UX
        // shape is identical to the success path.
        return emptyResponse(`chal_blocked_${Date.now().toString(36)}`);
      }

      const users = await withDbTransaction(db, (client) =>
        findUsersByRecoveryEmail(client, { appId, email })
      );
      // The wallet /signin would open, including one that lives on a
      // different user than `recovery_email` (verified pin or identity).
      const signIn = await withDbTransaction(db, (client) =>
        resolveExistingSignInWallet(client, { appId, email, rootOrganizationId: rootOrgId })
      );
      const signInWalletId = signIn.wallet?.id ?? null;

      // Walk every recovery_email user and collect sub-org wallets.
      // Passkey recovery stays on this walk. An OAuth wallet is included
      // only when it is the sign-in wallet: otherwise OTP_AUTH cannot
      // open it, and reporting it as a passkey would offer a code that
      // fails. Parent-org rows are skipped: OTP_AUTH is per sub-org.
      const sourceCandidates: Array<{
        resourceId: string;
        userId: string;
        externalUserId: string | null;
        organizationId: string;
        rootUserId: string | null;
        walletId: string | null;
        walletLabel: string;
        defaultAddress: string | null;
        defaultPublicKeyHex: string | null;
        createdAt: string;
        authMethod: "passkey" | "email";
      }> = [];
      const skipped: CandidateSkipCounts = {
        rootOrg: 0,
        oauth: 0,
        missingRootUser: 0,
        missingUser: 0
      };
      const seen = new Set<string>();
      const noteSkip = (id: string, reason: keyof CandidateSkipCounts) => {
        if (seen.has(id)) return;
        seen.add(id);
        skipped[reason] += 1;
      };

      for (const user of users) {
        const rows = await withDbTransaction(db, (client) =>
          listTurnkeyResourcesForUserForApp(client, { appId, userId: user.id })
        );
        for (const row of rows) {
          if (seen.has(row.id)) continue;
          if (row.organization_id === rootOrgId) {
            noteSkip(row.id, "rootOrg");
            continue;
          }
          if (row.auth_method === "oauth" && row.id !== signInWalletId) {
            noteSkip(row.id, "oauth");
            continue;
          }
          sourceCandidates.push(
            toSourceCandidate(row, { id: user.id, externalUserId: user.external_user_id })
          );
          seen.add(row.id);
        }
      }

      if (signIn.wallet && !seen.has(signIn.wallet.id)) {
        const row = signIn.wallet;
        if (!row.user_id) {
          noteSkip(row.id, "missingUser");
        } else if (row.organization_id === rootOrgId) {
          noteSkip(row.id, "rootOrg");
        } else {
          sourceCandidates.push(
            toSourceCandidate(row, {
              id: row.user_id,
              externalUserId: row.external_user_id
            })
          );
          seen.add(row.id);
        }
      }

      if (sourceCandidates.length === 0) {
        request.log.info(
          {
            appId,
            emailHash,
            matchedUsers: users.length,
            candidateCount: 0,
            skipped
          },
          "recovery.init.no_candidates"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.init",
            entityType: "recovery_challenge",
            entityId: null,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { emailHash, candidateCount: 0, matchedUsers: users.length, skipped },
            outcome: "succeeded"
          })
        );
        return emptyResponse(`chal_empty_${Date.now().toString(36)}`);
      }

      const candidates: RecoveryCandidate[] = [];
      const failed: Array<{ resourceId: string; error: string }> = [];

      for (const c of sourceCandidates) {
        if (!c.rootUserId) {
          // We need a root user id to address INIT_OTP_AUTH at -- if
          // the resource row was inserted before migration 007
          // (turnkey_root_user_id) we can't recover that wallet via
          // OTP. Skip silently; user can still recover other wallets
          // tied to the same email.
          skipped.missingRootUser += 1;
          failed.push({ resourceId: c.resourceId, error: "missing_root_user_id" });
          continue;
        }
        candidates.push({
          candidateToken: "", // filled after we know challengeId
          resourceId: c.resourceId,
          userId: c.userId,
          externalUserId: c.externalUserId,
          organizationId: c.organizationId,
          rootUserId: c.rootUserId,
          otpId: null,
          walletLabel: c.walletLabel,
          addressMasked: maskAddress(c.defaultAddress),
          walletId: c.walletId,
          defaultAddress: c.defaultAddress,
          defaultPublicKeyHex: c.defaultPublicKeyHex,
          createdAt: c.createdAt,
          authMethod: c.authMethod
        });
      }

      if (candidates.length === 0) {
        request.log.warn(
          {
            appId,
            emailHash,
            matchedUsers: users.length,
            sourceCandidateCount: sourceCandidates.length,
            failureCount: failed.length,
            failures: failed,
            skipped
          },
          "recovery.init.no_otp_capable_candidates"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.init",
            entityType: "recovery_challenge",
            entityId: null,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { emailHash, candidateCount: 0, failures: failed, skipped },
            outcome: "failed"
          })
        );
        return emptyResponse(`chal_otp_${Date.now().toString(36)}`);
      }

      // Persist with placeholder tokens, then back-fill once we know
      // the row id (which forms half of the hash) and persist again.
      // Two writes is fine -- the table is low-volume.
      const challenge = await withDbTransaction(db, (client) =>
        insertRecoveryChallenge(client, {
          appId,
          emailHash,
          candidates,
          ttlMs: CHALLENGE_TTL_MS
        })
      );

      const tokensFilled = candidates.map((c) => ({
        ...c,
        candidateToken: computeCandidateToken(challenge.id, c.resourceId)
      }));

      // Re-write candidates with tokens; verify resolves by the
      // (challengeId + token) pair so persisting these is required.
      await withDbTransaction(db, async (client) => {
        await client.query(
          `UPDATE recovery_challenges SET candidates = $2::jsonb WHERE id = $1`,
          [challenge.id, JSON.stringify(tokensFilled)]
        );
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId: null,
          eventType: "recovery.init",
          entityType: "recovery_challenge",
          entityId: challenge.id,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            emailHash,
            candidateCount: tokensFilled.length,
            failures: failed
          },
          outcome: "succeeded"
        });
      });

      request.log.info(
        {
          appId,
          emailHash,
          challengeId: challenge.id,
          matchedUsers: users.length,
          sourceCandidateCount: sourceCandidates.length,
          candidateCount: tokensFilled.length,
          failureCount: failed.length
        },
        "recovery.init.created"
      );

      // SECURITY: do NOT return `defaultAddress` (full address) here.
      // Doing so lets an attacker enumerate every wallet ever
      // registered with an email by calling /init with candidate
      // addresses. `addressMasked` is enough for the user to pick
      // which wallet to recover; the unmasked address is only
      // revealed after a successful OTP verification.
      return {
        challengeId: challenge.id,
        candidates: tokensFilled.map((c) => ({
          candidateToken: c.candidateToken,
          resourceId: c.resourceId,
          walletLabel: c.walletLabel,
          addressMasked: c.addressMasked,
          createdAt: c.createdAt,
          isCustodial: false,
          authMethod: c.authMethod
        })),
        emailMasked,
        expiresAt: challenge.expires_at
      };
    }
  );

  server.post(
    "/recovery/email/start",
    {
      schema: {
        summary:
          "Deprecated: legacy INIT_OTP_AUTH. Prefer POST /recovery/email/v2/start",
        tags: ["recovery"],
        body: StartBody,
        response: { 200: StartResponse }
      }
    },
    async (request, reply) => {
      const appId = (request as any).app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const db = getDbPool();
      const body = request.body as typeof StartBody.static;
      const email = body.email.trim();

      // App-store review login: a synthetic review challenge never hit
      // Turnkey, so "starting" it is a no-op that just confirms the
      // email + candidate token and echoes the masked email.
      const reviewCfg = getReviewLoginConfig(server.config);
      if (reviewCfg && isReviewChallengeId(body.challengeId)) {
        if (
          !isReviewEmail(reviewCfg, email) ||
          !reviewCandidateTokenMatches(body.challengeId, body.candidateToken)
        ) {
          return reply.badRequest("Recovery email does not match this challenge");
        }
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: body.challengeId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reviewLogin: true },
            outcome: "succeeded"
          })
        );
        return {
          emailMasked: maskEmail(email),
          expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS).toISOString()
        };
      }

      const challenge = await withDbTransaction(db, (client) =>
        getRecoveryChallenge(client, { appId, id: body.challengeId })
      );
      if (!challenge) {
        request.log.warn(
          { appId, challengeId: body.challengeId },
          "recovery.start.unknown_challenge"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: body.challengeId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "unknown_challenge" },
            outcome: "failed"
          })
        );
        return reply.notFound("Unknown challenge");
      }

      const startAvailability = classifyRecoveryChallengeAvailability(challenge);
      if (startAvailability === "not_pending") {
        request.log.warn(
          { appId, challengeId: challenge.id, status: challenge.status },
          "recovery.start.not_pending"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "not_pending", status: challenge.status },
            outcome: "failed"
          })
        );
        return reply.gone("Challenge already consumed or expired");
      }
      if (startAvailability === "expired") {
        request.log.warn(
          { appId, challengeId: challenge.id },
          "recovery.start.expired"
        );
        await withDbTransaction(db, async (client) => {
          await markRecoveryChallengeStatus(client, {
            id: challenge.id,
            status: "expired"
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "expired", expiresAt: challenge.expires_at },
            outcome: "failed"
          });
        });
        return reply.gone("Challenge expired");
      }

      // SECURITY: bind the OTP target email to the address proven at
      // /init. The challenge persists sha256(lowercased email); without
      // this check an attacker who knows a victim's recovery email could
      // /init, then /start with their OWN email and have Turnkey deliver
      // the recovery OTP to an address they control.
      if (!safeEqualHex(hashEmailForRateLimit(email), challenge.email_hash)) {
        request.log.warn(
          { appId, challengeId: challenge.id },
          "recovery.start.email_mismatch"
        );
        // SECURITY: an email mismatch here is an attempted OTP redirect
        // (caller knows a victim's challengeId but supplies a different
        // recovery email). Audit it on the tamper-evident chain.
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "email_mismatch" },
            outcome: "failed"
          })
        );
        return reply.badRequest("Recovery email does not match this challenge");
      }

      const candidateIndex = challenge.candidates.findIndex(
        (c) => c.candidateToken === body.candidateToken
      );
      if (candidateIndex < 0) {
        request.log.warn(
          { appId, challengeId: challenge.id },
          "recovery.start.unknown_candidate"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "unknown_candidate" },
            outcome: "failed"
          })
        );
        return reply.badRequest("Unknown candidateToken");
      }

      const candidate = challenge.candidates[candidateIndex]!;
      if (!candidate.rootUserId) {
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate)
          },
          "recovery.start.missing_root_user_id"
        );
        return reply.badRequest("Selected wallet cannot receive OTP recovery");
      }

      const startRequestedAtMs = Date.now();
      const previousOtpAgeMs = getOtpAgeMs(candidate, startRequestedAtMs);
      const previousOtpStartCount = getOtpStartCount(candidate);
      const previousOtpId = candidate.otpId;
      const isResend = Boolean(candidate.otpId);
      request.log.info(
        {
          appId,
          challengeId: challenge.id,
          ...recoveryOtpLogFields(candidate, startRequestedAtMs),
          isResend,
          previousOtpAgeMs,
          nextOtpStartCount: previousOtpStartCount + 1
        },
        "recovery.otp_start.requested"
      );

      // Resend hardening: refuse (without minting a new OTP) when a
      // resend would exceed the per-challenge send cap or arrives inside
      // the cooldown window. Both cut down on overlapping in-flight OTPs,
      // the root cause of the "old OTP / verification fails" reports.
      if (isResend) {
        const throttle = shouldThrottleResend(
          previousOtpAgeMs,
          previousOtpStartCount,
          { cooldownMs: RESEND_COOLDOWN_MS, maxSends: MAX_OTP_SENDS }
        );
        if (throttle.throttled) {
          const reason =
            throttle.reason === "max_sends"
              ? "max_sends_exceeded"
              : "resend_cooldown";
          request.log.warn(
            {
              appId,
              challengeId: challenge.id,
              ...recoveryOtpLogFields(candidate, startRequestedAtMs),
              isResend,
              previousOtpAgeMs,
              maxOtpSends: MAX_OTP_SENDS,
              resendCooldownMs: RESEND_COOLDOWN_MS,
              reason
            },
            `recovery.start.${reason}`
          );
          await withDbTransaction(db, (client) =>
            auditEvent({
              client,
              appId,
              requestId: request.id,
              userId: candidate.userId,
              eventType: "recovery.otp_start",
              entityType: "recovery_challenge",
              entityId: challenge.id,
              turnkeyActivityId: null,
              turnkeyRequestId: null,
              payloadJson: {
                reason,
                candidateResourceId: candidate.resourceId,
                isResend,
                otpStartCount: previousOtpStartCount
              },
              outcome: "failed"
            })
          );
          // Neutral copy: never reveal whether the cap vs cooldown fired
          // or anything about the underlying wallet/email.
          return reply.tooManyRequests(
            "Please wait before requesting another verification code"
          );
        }
      }

      try {
        const turnkey = getTurnkeyClient();
        // Structured so we can drop this route once no client still sends it.
        // No email or other PII: the challenge id is enough to count callers.
        request.log.info(
          { appId, challengeId: challenge.id, route: "start" },
          "recovery.legacy_otp_auth_used"
        );
        const {
          otpId,
          activityId,
          submitElapsedMs,
          pollElapsedMs,
          pollAttempts
        } = await turnkey.initOtpAuth({
          organizationId: candidate.organizationId,
          userId: candidate.rootUserId,
          contact: email,
          userIdentifier: otpUserIdentifier(appId, email),
          emailCustomization: buildOtpEmailCustomization(server.config)
        });
        const turnkeyElapsedMs = Date.now() - startRequestedAtMs;

        // Read-modify-write the candidate under a row lock so concurrent
        // resends on the same challenge cannot lose each other's otpId /
        // otpStartCount. Re-resolving the candidate from the locked row
        // (rather than the pre-Turnkey snapshot) makes last-write-wins
        // deterministic. The verify attempt counter is NOT reset on a
        // resend: VERIFY_MAX_ATTEMPTS is a budget for the whole challenge,
        // not per code.
        const updatedCandidate = await withDbTransaction(db, async (client) => {
          const locked = await getRecoveryChallengeForUpdate(client, {
            appId,
            id: challenge.id
          });
          const lockedCandidates = locked?.candidates ?? challenge.candidates;
          const lockedIndex = lockedCandidates.findIndex(
            (c) => c.candidateToken === body.candidateToken
          );
          const baseCandidate =
            lockedIndex >= 0 ? lockedCandidates[lockedIndex]! : candidate;
          const nextCandidate = recordOtpStart(baseCandidate, { otpId, otpFlow: "legacy_auth" });
          const candidates = lockedCandidates.map((c, i) =>
            i === lockedIndex ? nextCandidate : c
          );
          await updateRecoveryChallengeCandidates(client, {
            id: challenge.id,
            candidates
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: activityId,
            turnkeyRequestId: null,
            payloadJson: {
              candidateResourceId: candidate.resourceId,
              isResend,
              otpStartCount: nextCandidate.otpStartCount
            },
            outcome: "succeeded"
          });
          return nextCandidate;
        });

        request.log.info(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(updatedCandidate),
            isResend,
            previousOtpAgeMs,
            ...(isResend
              ? { previousOtpIdHash: fingerprintOtpId(previousOtpId) }
              : {}),
            turnkeyElapsedMs,
            turnkeySubmitElapsedMs: submitElapsedMs,
            turnkeyPollElapsedMs: pollElapsedMs,
            turnkeyPollAttempts: pollAttempts,
            turnkeyActivityId: activityId
          },
          "recovery.otp_start.succeeded"
        );

        return {
          emailMasked: maskEmail(email),
          expiresAt: challenge.expires_at
        };
      } catch (err: any) {
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate, startRequestedAtMs),
            isResend,
            previousOtpAgeMs,
            turnkeyElapsedMs: Date.now() - startRequestedAtMs,
            err: turnkeyErrorText(err, email)
          },
          "recovery.start.otp_failed"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.otp_start",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              candidateResourceId: candidate.resourceId,
              isResend,
              otpStartCount: previousOtpStartCount,
              error: turnkeyErrorText(err, email)
            },
            outcome: "failed"
          })
        );
        return reply.internalServerError("Failed to send verification code");
      }
    }
  );

  server.post(
    "/recovery/email/verify",
    {
      schema: {
        summary:
          "Deprecated: legacy OTP_AUTH (plaintext code, credentialBundle). Prefer POST /recovery/email/v2/verify",
        tags: ["recovery"],
        body: VerifyBody,
        response: { 200: VerifyResponse }
      }
    },
    async (request, reply) => {
      const appId = (request as any).app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const db = getDbPool();
      const body = request.body as typeof VerifyBody.static;

      // App-store review login: validate the static code and return a
      // server-produced credential bundle for the dummy mainnet wallet.
      // No DB challenge, no Turnkey OTP_AUTH.
      const reviewCfg = getReviewLoginConfig(server.config);
      if (reviewCfg && isReviewChallengeId(body.challengeId)) {
        if (!reviewCandidateTokenMatches(body.challengeId, body.candidateToken)) {
          return reply.badRequest("Unknown candidateToken");
        }
        if (!reviewOtpMatches(reviewCfg, body.code)) {
          request.log.warn(
            { appId, challengeId: body.challengeId },
            "recovery.verify.review_login_bad_code"
          );
          await withDbTransaction(db, (client) =>
            auditEvent({
              client,
              appId,
              requestId: request.id,
              userId: null,
              eventType: "recovery.verify",
              entityType: "recovery_challenge",
              entityId: body.challengeId,
              turnkeyActivityId: null,
              turnkeyRequestId: null,
              payloadJson: { reviewLogin: true, reason: "invalid_code" },
              outcome: "failed"
            })
          );
          return reply.unauthorized("Invalid or expired code");
        }
        let response;
        try {
          response = buildReviewVerifyResponse(reviewCfg, {
            ephemeralPublicKey: body.ephemeralPublicKey,
            expiresInSeconds: Number(RECOVERY_API_KEY_TTL_SECONDS)
          });
        } catch (err: any) {
          request.log.warn(
            { appId, challengeId: body.challengeId, err: String(err?.message ?? err) },
            "recovery.verify.review_login_bad_target_key"
          );
          return reply.badRequest("Invalid ephemeral public key");
        }
        request.log.info(
          { appId, challengeId: body.challengeId },
          "recovery.verify.review_login"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: body.challengeId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reviewLogin: true,
              organizationId: reviewCfg.organizationId
            },
            outcome: "succeeded"
          })
        );
        return response;
      }

      const challenge = await withDbTransaction(db, (client) =>
        getRecoveryChallenge(client, { appId, id: body.challengeId })
      );
      if (!challenge) {
        request.log.warn(
          { appId, challengeId: body.challengeId },
          "recovery.verify.unknown_challenge"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: body.challengeId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "unknown_challenge" },
            outcome: "failed"
          })
        );
        return reply.notFound("Unknown challenge");
      }

      const verifyAvailability = classifyRecoveryChallengeAvailability(challenge);
      if (verifyAvailability === "not_pending") {
        request.log.warn(
          { appId, challengeId: challenge.id, status: challenge.status },
          "recovery.verify.not_pending"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "not_pending", status: challenge.status },
            outcome: "failed"
          })
        );
        return reply.gone("Challenge already consumed or expired");
      }
      if (verifyAvailability === "expired") {
        request.log.warn(
          { appId, challengeId: challenge.id },
          "recovery.verify.expired"
        );
        await withDbTransaction(db, async (client) => {
          await markRecoveryChallengeStatus(client, {
            id: challenge.id,
            status: "expired"
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "expired", expiresAt: challenge.expires_at },
            outcome: "failed"
          });
        });
        return reply.gone("Challenge expired");
      }
      if (challenge.attempts >= VERIFY_MAX_ATTEMPTS) {
        // SECURITY: attempts cap reached on the fast-path read. This is
        // a brute-force signal -- audit it on the tamper-evident chain.
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            attempts: challenge.attempts,
            maxAttempts: VERIFY_MAX_ATTEMPTS
          },
          "recovery.verify.attempts_exceeded"
        );
        await withDbTransaction(db, async (client) => {
          await markRecoveryChallengeStatus(client, {
            id: challenge.id,
            status: "failed"
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reason: "attempts_exceeded",
              attempts: challenge.attempts,
              maxAttempts: VERIFY_MAX_ATTEMPTS
            },
            outcome: "failed"
          });
        });
        return reply.tooManyRequests("Too many verification attempts");
      }

      const candidate = challenge.candidates.find(
        (c) => c.candidateToken === body.candidateToken
      );
      if (!candidate) {
        request.log.warn(
          { appId, challengeId: challenge.id },
          "recovery.verify.unknown_candidate"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: null,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { reason: "unknown_candidate" },
            outcome: "failed"
          })
        );
        return reply.badRequest("Unknown candidateToken");
      }
      if (!candidate.otpId) {
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate),
            codeLength: body.code.length
          },
          "recovery.verify.no_otp_started"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reason: "no_otp_started",
              candidateResourceId: candidate.resourceId
            },
            outcome: "failed"
          })
        );
        return reply.badRequest("Verification code has not been sent for this wallet");
      }

      // Optional sanity check -- if the client claims a particular
      // externalUserId (case a: lost passkey on-device), it must
      // match the candidate's user. Catches stale clients hitting an
      // older challenge.
      if (
        body.externalUserId &&
        candidate.externalUserId &&
        body.externalUserId !== candidate.externalUserId
      ) {
        // SECURITY: client asserted an externalUserId that does not own
        // this candidate -- a stale client or an attempted cross-user
        // recovery. Audit on the tamper-evident chain.
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate)
          },
          "recovery.verify.external_user_mismatch"
        );
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reason: "external_user_mismatch",
              candidateResourceId: candidate.resourceId
            },
            outcome: "failed"
          })
        );
        return reply.badRequest("externalUserId does not match candidate");
      }

      // Observability (from OTP observability work): record the verify
      // attempt before it is counted.
      const verifyRequestedAtMs = Date.now();
      const verifyAttempt = challenge.attempts + 1;
      request.log.info(
        {
          appId,
          challengeId: challenge.id,
          ...recoveryOtpLogFields(candidate, verifyRequestedAtMs),
          attempt: verifyAttempt,
          codeLength: body.code.length,
          hasExternalUserId: Boolean(body.externalUserId)
        },
        "recovery.verify.requested"
      );

      // Count the attempt atomically: the UPDATE only succeeds while
      // the challenge is pending AND under the cap, so concurrent
      // verifies can't both slip past the earlier fast-path check.
      const attemptRow = await withDbTransaction(db, async (client) => {
        const incremented = await incrementRecoveryAttemptIfUnderCap(client, {
          id: challenge.id,
          appId,
          maxAttempts: VERIFY_MAX_ATTEMPTS
        });
        if (!incremented) return null;
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId: candidate.userId,
          eventType: "recovery.verify",
          entityType: "recovery_challenge",
          entityId: challenge.id,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            candidateResourceId: candidate.resourceId,
            attempt: incremented.attempts,
            otpStartCount: getOtpStartCount(candidate)
          },
          outcome: "requested"
        });
        return incremented;
      });

      if (!attemptRow) {
        // SECURITY: the atomic guard refused to count this attempt
        // (cap reached or challenge no longer pending under concurrency).
        // This is a brute-force signal -- audit on the tamper-evident
        // chain. Distinct from the fast-path `attempts_exceeded` above so
        // we can tell the race-loser path apart in downstream analysis.
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate),
            attempt: verifyAttempt,
            maxAttempts: VERIFY_MAX_ATTEMPTS
          },
          "recovery.verify.attempts_exceeded_atomic"
        );
        await withDbTransaction(db, async (client) => {
          await markRecoveryChallengeStatus(client, {
            id: challenge.id,
            status: "failed"
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              reason: "attempts_exceeded_atomic",
              candidateResourceId: candidate.resourceId,
              attempt: verifyAttempt,
              maxAttempts: VERIFY_MAX_ATTEMPTS
            },
            outcome: "failed"
          });
        });
        return reply.tooManyRequests("Too many verification attempts");
      }

      // Close the resend/verify race: a slow-arriving resend may have
      // overwritten this candidate's otpId after we snapshotted the
      // challenge at entry. Re-fetch the latest challenge and re-resolve
      // the candidate by token so we authenticate against the otpId
      // currently bound to it, not the stale snapshot.
      const latestChallenge = await withDbTransaction(db, (client) =>
        getRecoveryChallenge(client, { appId, id: challenge.id })
      );
      const latestCandidate =
        latestChallenge?.candidates.find(
          (c) => c.candidateToken === body.candidateToken
        ) ?? candidate;
      const effectiveOtpId = latestCandidate.otpId ?? candidate.otpId;
      const otpIdHashDrift =
        fingerprintOtpId(effectiveOtpId) !== fingerprintOtpId(candidate.otpId);

      if (latestCandidate.otpFlow === "encrypted_v3") {
        request.log.warn(
          { appId, challengeId: challenge.id, route: "verify" },
          "recovery.verify.legacy_flow_mismatch"
        );
        return reply.badRequest("This code was sent for encrypted OTP verification");
      }

      try {
        const turnkey = getTurnkeyClient();
        request.log.info(
          { appId, challengeId: challenge.id, route: "verify" },
          "recovery.legacy_otp_auth_used"
        );
        const apiKeyName = `recovery-${Date.now().toString(36)}`;
        const otpResult = await turnkey.otpAuth({
          organizationId: candidate.organizationId,
          otpId: effectiveOtpId,
          otpCode: body.code,
          targetPublicKey: body.ephemeralPublicKey,
          apiKeyName,
          expirationSeconds: RECOVERY_API_KEY_TTL_SECONDS
        });
        const turnkeyElapsedMs = Date.now() - verifyRequestedAtMs;

        // Optionally validate that the user record's externalUserId
        // matches what the client supplied. We've checked equality
        // above; here we just make sure the user still exists.
        if (body.externalUserId) {
          await withDbTransaction(db, async (client) => {
            const user = await getUserByExternalId(client, {
              appId,
              externalUserId: body.externalUserId!
            });
            if (!user) {
              throw new Error("Bound externalUserId no longer exists");
            }
          });
        }

        await withDbTransaction(db, async (client) => {
          await markRecoveryChallengeStatus(client, {
            id: challenge.id,
            status: "consumed"
          });
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: otpResult.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              candidateResourceId: candidate.resourceId,
              apiKeyId: otpResult.apiKeyId,
              attempt: verifyAttempt,
              otpStartCount: getOtpStartCount(candidate)
            },
            outcome: "succeeded"
          });
        });

        request.log.info(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate),
            attempt: verifyAttempt,
            ...(otpIdHashDrift ? { otpIdHashDrift: true } : {}),
            turnkeyElapsedMs,
            turnkeyActivityId: otpResult.activityId,
            apiKeyId: otpResult.apiKeyId
          },
          "recovery.verify.succeeded"
        );

        return {
          credentialBundle: otpResult.credentialBundle,
          organizationId: candidate.organizationId,
          rootUserId: candidate.rootUserId,
          walletId: candidate.walletId,
          resourceId: candidate.resourceId,
          defaultAddress: candidate.defaultAddress,
          defaultPublicKeyHex: candidate.defaultPublicKeyHex,
          externalUserId: candidate.externalUserId,
          authMethod: candidate.authMethod,
          expiresInSeconds: Number(RECOVERY_API_KEY_TTL_SECONDS)
        };
      } catch (err: any) {
        await withDbTransaction(db, (client) =>
          auditEvent({
            client,
            appId,
            requestId: request.id,
            userId: candidate.userId,
            eventType: "recovery.verify",
            entityType: "recovery_challenge",
            entityId: challenge.id,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: {
              candidateResourceId: candidate.resourceId,
              attempt: verifyAttempt,
              otpStartCount: getOtpStartCount(candidate),
              error: turnkeyErrorText(err)
            },
            outcome: "failed"
          })
        );
        request.log.warn(
          {
            appId,
            challengeId: challenge.id,
            ...recoveryOtpLogFields(candidate),
            attempt: verifyAttempt,
            ...(otpIdHashDrift ? { otpIdHashDrift: true } : {}),
            codeLength: body.code.length,
            turnkeyElapsedMs: Date.now() - verifyRequestedAtMs,
            err: turnkeyErrorText(err)
          },
          "recovery.verify.failed"
        );
        return reply.unauthorized("Invalid or expired code");
      }
    }
  );
};
