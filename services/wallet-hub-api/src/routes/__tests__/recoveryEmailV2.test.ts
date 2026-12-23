import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashEmailForRateLimit, type RecoveryChallengeRow } from "../../db/recovery.js";
import { initOtpEmailParams } from "../recoverySignin.js";

/**
 * Encrypted recovery OTP: INIT_OTP_V3 (appName at the top level), a
 * verify that never receives a plaintext code, and a session instead
 * of a credentialBundle. The legacy /start and /verify routes stay
 * on INIT_OTP_AUTH / OTP_AUTH.
 */

const EMAIL = "user@example.com";
const CHALLENGE_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "candidate-token-1";
const PLAINTEXT_CODE = "000000";
const PUBLIC_KEY = "02" + "ab".repeat(32);

const mocks = vi.hoisted(() => {
  const state = { row: null as RecoveryChallengeRow | null };
  const clone = () => (state.row ? structuredClone(state.row) : null);
  const lines: string[] = [];
  return {
    state,
    lines,
    getRecoveryChallenge: vi.fn(async () => clone()),
    getRecoveryChallengeForUpdate: vi.fn(async () => clone()),
    updateRecoveryChallengeCandidates: vi.fn(async (_c: unknown, p: { candidates: RecoveryChallengeRow["candidates"] }) => {
      state.row!.candidates = structuredClone(p.candidates);
      return clone();
    }),
    markRecoveryChallengeStatus: vi.fn(async (_c: unknown, p: { status: RecoveryChallengeRow["status"]; expiresAt?: Date }) => {
      state.row!.status = p.status;
      if (p.expiresAt) state.row!.expires_at = p.expiresAt.toISOString();
    }),
    incrementRecoveryAttemptIfUnderCap: vi.fn(async (_c: unknown, p: { maxAttempts: number }) => {
      const row = state.row;
      if (!row || row.status !== "pending" || row.attempts >= p.maxAttempts) return null;
      row.attempts += 1;
      return clone();
    }),
    turnkey: {
      initOtpAuth: vi.fn(async () => ({
        otpId: "otp-legacy",
        activityId: "act-legacy",
        submitElapsedMs: 0,
        pollElapsedMs: 0,
        pollAttempts: 0
      })),
      otpAuth: vi.fn(async () => ({
        credentialBundle: "bundle-legacy",
        apiKeyId: "key-legacy",
        activityId: "act-legacy-auth"
      })),
      initOtp: vi.fn(async () => ({
        otpId: "otp-v3",
        otpEncryptionTargetBundle: "target-bundle",
        activityId: "act-init-v3"
      })),
      verifyOtp: vi.fn(async () => ({
        verificationToken: "",
        activityId: "act-verify-v2"
      })),
      otpLogin: vi.fn(async () => ({ session: "session-jwt", activityId: "act-login-v2" }))
    }
  };
});

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({})
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../db/recovery.js", async (orig) => ({
  ...(await orig<typeof import("../../db/recovery.js")>()),
  getRecoveryChallenge: mocks.getRecoveryChallenge,
  getRecoveryChallengeForUpdate: mocks.getRecoveryChallengeForUpdate,
  updateRecoveryChallengeCandidates: mocks.updateRecoveryChallengeCandidates,
  markRecoveryChallengeStatus: mocks.markRecoveryChallengeStatus,
  incrementRecoveryAttemptIfUnderCap: mocks.incrementRecoveryAttemptIfUnderCap
}));

import { registerRecoveryRoutes } from "../recovery.js";

function verificationToken(publicKey = PUBLIC_KEY): string {
  const payload = Buffer.from(
    JSON.stringify({
      id: "token-1",
      contact: EMAIL,
      public_key: publicKey,
      exp: String(Date.now() + 5 * 60 * 1000)
    })
  ).toString("base64url");
  return `eyJhbGciOiJFUzI1NiJ9.${payload}.sig`;
}

function seedChallenge() {
  mocks.state.row = {
    id: CHALLENGE_ID,
    app_id: "app",
    email_hash: hashEmailForRateLimit(EMAIL),
    candidates: [
      {
        candidateToken: TOKEN,
        resourceId: "resource-1",
        userId: "user-1",
        externalUserId: "ext-1",
        organizationId: "sub-org-1",
        rootUserId: "root-user-1",
        otpId: null,
        walletLabel: "Wallet",
        addressMasked: "tb1p...abcd",
        walletId: "wallet-1",
        defaultAddress: "tb1p-addr",
        defaultPublicKeyHex: "02" + "aa".repeat(32),
        createdAt: "2026-01-01T00:00:00Z",
        authMethod: "passkey"
      }
    ],
    status: "pending",
    attempts: 0,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    consumed_at: null,
    otp_id: null
  };
}

async function buildServer(config: Record<string, unknown> = {}) {
  mocks.lines.length = 0;
  const app = Fastify({
    logger: {
      level: "info",
      stream: { write: (msg: string) => { mocks.lines.push(msg); } }
    }
  });
  app.decorate("config", config as never);
  app.addHook("onRequest", async (request) => {
    (request as { app?: { appId: string } }).app = { appId: "app" };
  });
  await app.register(sensible);
  await app.register(registerRecoveryRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

const startV2 = (app: Awaited<ReturnType<typeof buildServer>>) =>
  app.inject({
    method: "POST",
    url: "/v1/recovery/email/v2/start",
    payload: { challengeId: CHALLENGE_ID, candidateToken: TOKEN, email: EMAIL }
  });

const clientSignature = {
  scheme: "CLIENT_SIGNATURE_SCHEME_API_P256" as const,
  publicKey: PUBLIC_KEY,
  message: "{\"login\":{\"publicKey\":\"" + PUBLIC_KEY + "\"}}",
  signature: "ab".repeat(32)
};

describe("initOtpEmailParams", () => {
  it("puts appName at the top level and leaves the rest in emailCustomization", () => {
    expect(
      initOtpEmailParams({
        appName: "Arch Wallet",
        logoUrl: "https://cdn.example/logo.png",
        templateId: "tmpl-1",
        sendFromEmailAddress: "notifs@mail.example.com",
        sendFromEmailName: "Arch",
        replyToEmailAddress: "reply@mail.example.com"
      })
    ).toEqual({
      appName: "Arch Wallet",
      sendFromEmailAddress: "notifs@mail.example.com",
      sendFromEmailSenderName: "Arch",
      replyToEmailAddress: "reply@mail.example.com",
      emailCustomization: { logoUrl: "https://cdn.example/logo.png", templateId: "tmpl-1" }
    });
    expect(initOtpEmailParams(undefined)).toEqual({ appName: "Arch Wallet" });
    expect(initOtpEmailParams({ logoUrl: "https://cdn.example/logo.png" }).emailCustomization).not.toHaveProperty(
      "appName"
    );
  });
});

describe("encrypted email recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedChallenge();
    mocks.turnkey.verifyOtp.mockImplementation(async () => ({
      verificationToken: verificationToken(),
      activityId: "act-verify-v2"
    }));
  });

  it("starts with INIT_OTP_V3, verifies the encrypted bundle, and logs in to a session", async () => {
    const app = await buildServer({
      TURNKEY_OTP_EMAIL_APP_NAME: "Arch Wallet",
      TURNKEY_OTP_EMAIL_LOGO_URL: "https://cdn.example/logo.png",
      TURNKEY_OTP_EMAIL_TEMPLATE_ID: "tmpl-1"
    });

    const started = await startV2(app);
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      otpEncryptionTargetBundle: "target-bundle",
      emailMasked: expect.any(String)
    });
    expect(started.json()).not.toHaveProperty("credentialBundle");
    expect(mocks.turnkey.initOtp).toHaveBeenCalledWith(
      expect.objectContaining({
        appName: "Arch Wallet",
        contact: EMAIL,
        emailCustomization: {
          logoUrl: "https://cdn.example/logo.png",
          templateId: "tmpl-1"
        }
      })
    );
    expect(mocks.turnkey.initOtp).not.toHaveBeenCalledWith(
      expect.objectContaining({
        emailCustomization: expect.objectContaining({ appName: expect.anything() })
      })
    );
    expect(mocks.turnkey.initOtpAuth).not.toHaveBeenCalled();

    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/verify",
      payload: {
        challengeId: CHALLENGE_ID,
        candidateToken: TOKEN,
        encryptedOtpBundle: "enc-bundle",
        code: PLAINTEXT_CODE
      }
    });
    expect(verified.statusCode).toBe(200);
    const verifiedBody = verified.json();
    expect(verifiedBody.verificationToken).toEqual(expect.any(String));
    expect(verifiedBody.organizationId).toBe("sub-org-1");
    expect(verifiedBody).not.toHaveProperty("credentialBundle");
    expect(verifiedBody).not.toHaveProperty("session");
    expect(mocks.turnkey.verifyOtp).toHaveBeenCalledWith({
      otpId: "otp-v3",
      encryptedOtpBundle: "enc-bundle",
      expirationSeconds: "300"
    });
    expect(JSON.stringify(mocks.turnkey.verifyOtp.mock.calls)).not.toContain(PLAINTEXT_CODE);
    expect(mocks.turnkey.otpAuth).not.toHaveBeenCalled();

    const session = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/session",
      payload: {
        challengeId: CHALLENGE_ID,
        candidateToken: TOKEN,
        verificationToken: verifiedBody.verificationToken,
        publicKey: PUBLIC_KEY,
        clientSignature,
        expirationSeconds: 3600
      }
    });
    expect(session.statusCode).toBe(200);
    expect(session.json().session).toBe("session-jwt");
    expect(session.json().expiresInSeconds).toBe(3600);
    expect(session.json()).not.toHaveProperty("credentialBundle");
    expect(mocks.turnkey.otpLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "sub-org-1",
        verificationToken: verifiedBody.verificationToken,
        publicKey: PUBLIC_KEY,
        clientSignature,
        expirationSeconds: "3600"
      })
    );
    expect(JSON.stringify(mocks.turnkey.otpLogin.mock.calls)).not.toContain(PLAINTEXT_CODE);
    expect(mocks.lines.join("")).not.toContain(EMAIL);

    await app.close();
  });

  it("takes a session as long as Arch Wallet's longest auto-lock, 7 days, and none longer", async () => {
    const app = await buildServer();
    const open = async (expirationSeconds: number) =>
      (
        await app.inject({
          method: "POST",
          url: "/v1/recovery/email/v2/session",
          payload: {
            challengeId: CHALLENGE_ID,
            candidateToken: TOKEN,
            verificationToken: "token",
            publicKey: PUBLIC_KEY,
            clientSignature,
            expirationSeconds
          }
        })
      ).json();

    // No attempt was started, so a length the route takes gets as far as looking one up.
    expect(JSON.stringify(await open(604_800))).not.toContain("expirationSeconds");
    expect(JSON.stringify(await open(604_801))).toContain("expirationSeconds");
    await app.close();
  });

  it("refuses to finish an encrypted attempt with legacy OTP_AUTH, and a legacy attempt with VERIFY_OTP_V2", async () => {
    const app = await buildServer();

    expect((await startV2(app)).statusCode).toBe(200);
    const legacyVerify = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/verify",
      payload: {
        challengeId: CHALLENGE_ID,
        candidateToken: TOKEN,
        code: PLAINTEXT_CODE,
        ephemeralPublicKey: "04" + "bb".repeat(64)
      }
    });
    expect(legacyVerify.statusCode).toBe(400);
    expect(mocks.turnkey.otpAuth).not.toHaveBeenCalled();

    seedChallenge();
    const legacyStart = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/start",
      payload: { challengeId: CHALLENGE_ID, candidateToken: TOKEN, email: EMAIL }
    });
    expect(legacyStart.statusCode).toBe(200);
    expect(mocks.turnkey.initOtpAuth).toHaveBeenCalledTimes(1);
    expect(mocks.lines.some((line) => line.includes("recovery.legacy_otp_auth_used"))).toBe(true);
    expect(mocks.lines.join("")).not.toContain(EMAIL);

    const encryptedVerify = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/verify",
      payload: { challengeId: CHALLENGE_ID, candidateToken: TOKEN, encryptedOtpBundle: "enc-bundle" }
    });
    expect(encryptedVerify.statusCode).toBe(400);
    expect(mocks.turnkey.verifyOtp).not.toHaveBeenCalled();

    const legacyVerified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/verify",
      payload: {
        challengeId: CHALLENGE_ID,
        candidateToken: TOKEN,
        code: PLAINTEXT_CODE,
        ephemeralPublicKey: "04" + "bb".repeat(64)
      }
    });
    expect(legacyVerified.statusCode).toBe(200);
    expect(legacyVerified.json().credentialBundle).toBe("bundle-legacy");
    expect(mocks.lines.filter((line) => line.includes("recovery.legacy_otp_auth_used"))).toHaveLength(2);

    await app.close();
  });
});
