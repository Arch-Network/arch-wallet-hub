import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Recovery email confirmation: a code proves the inbox before the
 * address becomes the active recovery email. Challenges are bound to
 * the session user, the app, and the address.
 */

const APP = "app";
const USER = "user-1";
const OTHER = "user-2";
const EMAIL = "ada.wallet@example.com";

function tokenFor(contact: string): string {
  const claims = { contact, exp: "4102444800000", id: "token-1", public_key: "02" + "ee".repeat(32) };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

const mocks = vi.hoisted(() => {
  const users = new Map<string, any>();
  const challenges = new Map<string, any>();
  let seq = 0;
  return {
    users,
    challenges,
    sessionUserId: "user-1",
    reset() {
      users.clear();
      challenges.clear();
      seq = 0;
      this.sessionUserId = USER;
      users.set(USER, {
        id: USER,
        recovery_email: null,
        recovery_email_pending: null,
        recovery_email_verified_at: null,
      });
      users.set(OTHER, {
        id: OTHER,
        recovery_email: "other@example.com",
        recovery_email_pending: null,
        recovery_email_verified_at: null,
      });
    },
    turnkey: {
      initOtp: vi.fn(async () => ({
        otpId: "otp-1",
        otpEncryptionTargetBundle: "bundle-target",
        activityId: "act-init",
      })),
      verifyOtp: vi.fn(async () => ({ verificationToken: tokenFor(EMAIL), activityId: "act-verify" })),
      updateUserEmail: vi.fn(async () => ({ activityId: "act-email" })),
    },
    nextId() {
      seq += 1;
      return `11111111-1111-4111-8111-${String(seq).padStart(12, "0")}`;
    },
  };
});

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({}),
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../auth/sessionToken.js", async (orig) => ({
  ...(await orig<typeof import("../../auth/sessionToken.js")>()),
  resolveSessionToken: async () => ({
    sessionId: "sess",
    appId: APP,
    userId: mocks.sessionUserId,
    externalUserId: "ext-1",
  }),
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  userHasCredentials: async () => true,
}));
vi.mock("../../db/queries.js", async (orig) => ({
  ...(await orig<typeof import("../../db/queries.js")>()),
  listTurnkeyResourcesForUserForApp: async () => [
    {
      id: "res-1",
      organization_id: "sub-1",
      turnkey_root_user_id: "root-1",
    },
  ],
}));
vi.mock("../../db/identities.js", async (orig) => ({
  ...(await orig<typeof import("../../db/identities.js")>()),
  claimEmailIdentity: async () => ({ ok: true }),
  setVerifiedPrimaryEmail: async () => true,
}));
vi.mock("../../db/recoveryEmail.js", () => ({
  getRecoveryEmailState: async (_c: unknown, p: { userId: string }) => mocks.users.get(p.userId) ?? null,
  setPendingRecoveryEmail: async (_c: unknown, p: { userId: string; email: string }) => {
    const user = mocks.users.get(p.userId);
    user.recovery_email_pending = p.email.trim().toLowerCase();
  },
  activateConfirmedRecoveryEmail: async (_c: unknown, p: { userId: string; email: string }) => {
    const user = mocks.users.get(p.userId);
    const email = p.email.trim().toLowerCase();
    if (user.recovery_email_pending !== email && user.recovery_email !== email) return false;
    user.recovery_email = email;
    user.recovery_email_verified_at = "now";
    user.recovery_email_pending = null;
    return true;
  },
  countRecentConfirmations: async () => mocks.challenges.size,
  insertConfirmation: async (_c: unknown, p: { userId: string; emailHash: string; otpId: string }) => {
    const row = {
      id: mocks.nextId(),
      app_id: APP,
      user_id: p.userId,
      email_hash: p.emailHash,
      otp_id: p.otpId,
      status: "pending",
      attempts: 0,
      otp_start_count: 1,
      otp_started_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    };
    mocks.challenges.set(row.id, row);
    return row;
  },
  getConfirmation: async (_c: unknown, p: { id: string }) => mocks.challenges.get(p.id) ?? null,
  getConfirmationForUpdate: async (_c: unknown, p: { id: string }) => mocks.challenges.get(p.id) ?? null,
  recordConfirmationSend: async (_c: unknown, p: { id: string; otpId: string }) => {
    const row = mocks.challenges.get(p.id);
    if (!row) return null;
    row.otp_id = p.otpId;
    row.otp_start_count += 1;
    row.otp_started_at = new Date().toISOString();
    return row;
  },
  incrementConfirmationAttempt: async (_c: unknown, p: { id: string; maxAttempts: number }) => {
    const row = mocks.challenges.get(p.id);
    if (!row || row.status !== "pending" || row.attempts >= p.maxAttempts) return null;
    row.attempts += 1;
    return row;
  },
  markConfirmationStatus: async (_c: unknown, p: { id: string; status: string }) => {
    const row = mocks.challenges.get(p.id);
    if (row) row.status = p.status;
  },
}));

import { hashEmailForRateLimit } from "../../db/recovery.js";
import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerRecoveryEmailConfirmRoutes } from "../recoveryEmailConfirm.js";

async function buildServer() {
  const app = Fastify();
  app.decorate("config", { TURNKEY_ORGANIZATION_ID: "root-org" } as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: APP, apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  await app.register(registerSessionAuth);
  await app.register(async (scoped) => {
    registerRecoveryEmailConfirmRoutes(scoped);
  }, { prefix: "/v1" });
  await app.ready();
  return app;
}

const auth = { authorization: "Bearer whs_v1_test" };

async function start(app: Awaited<ReturnType<typeof buildServer>>, email = EMAIL) {
  return app.inject({
    method: "POST",
    url: "/v1/recovery/email/confirm/start",
    headers: auth,
    payload: { email },
  });
}

describe("recovery email confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
    mocks.turnkey.verifyOtp.mockResolvedValue({ verificationToken: tokenFor(EMAIL), activityId: "act-verify" });
  });

  it("keeps a new address pending until the code succeeds", async () => {
    const app = await buildServer();
    const started = await start(app);
    expect(started.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBeNull();
    expect(mocks.users.get(USER).recovery_email_pending).toBe(EMAIL);
    expect(mocks.turnkey.initOtp).toHaveBeenCalledWith(expect.objectContaining({ contact: EMAIL }));

    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBe(EMAIL);
    expect(mocks.users.get(USER).recovery_email_verified_at).toBeTruthy();
    expect(mocks.turnkey.updateUserEmail).toHaveBeenCalledWith({
      organizationId: "sub-1",
      userId: "root-1",
      userEmail: EMAIL,
    });
    await app.close();
  });

  it("leaves the previous recovery email in place until the new address is confirmed", async () => {
    mocks.users.get(USER).recovery_email = "old@example.com";
    mocks.users.get(USER).recovery_email_verified_at = "then";
    const app = await buildServer();
    const started = await start(app, "new@example.com");
    expect(started.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBe("old@example.com");
    expect(mocks.users.get(USER).recovery_email_pending).toBe("new@example.com");
    await app.close();
  });

  it("rejects a code from a different user", async () => {
    const app = await buildServer();
    const started = await start(app);
    mocks.sessionUserId = OTHER;
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(404);
    expect(mocks.users.get(USER).recovery_email).toBeNull();
    await app.close();
  });

  it("rejects a replayed code", async () => {
    const app = await buildServer();
    const started = await start(app);
    const payload = { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" };
    expect((await app.inject({ method: "POST", url: "/v1/recovery/email/confirm/verify", headers: auth, payload })).statusCode).toBe(200);
    const replay = await app.inject({ method: "POST", url: "/v1/recovery/email/confirm/verify", headers: auth, payload });
    expect(replay.statusCode).toBe(410);
    await app.close();
  });

  it("rejects an expired challenge", async () => {
    const app = await buildServer();
    const started = await start(app);
    mocks.challenges.get(started.json().challengeId).expires_at = new Date(Date.now() - 1000).toISOString();
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(410);
    expect(mocks.turnkey.verifyOtp).not.toHaveBeenCalled();
    await app.close();
  });

  it("stops after the attempt limit", async () => {
    const app = await buildServer();
    const started = await start(app);
    mocks.challenges.get(started.json().challengeId).attempts = 5;
    mocks.turnkey.verifyOtp.mockRejectedValue(new Error("bad code"));
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(429);
    await app.close();
  });

  it("rate limits confirmation starts", async () => {
    const app = await buildServer();
    for (let i = 0; i < 10; i++) mocks.challenges.set(`seed-${i}`, { id: `seed-${i}` });
    const started = await start(app);
    expect(started.statusCode).toBe(429);
    expect(mocks.turnkey.initOtp).not.toHaveBeenCalled();
    await app.close();
  });

  it("requires a session to replace or confirm an address", async () => {
    const app = await buildServer();
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/start",
      payload: { email: EMAIL },
    });
    expect(started.statusCode).toBe(401);
    await app.close();
  });

  it("does not say whether the address belongs to another account", async () => {
    const app = await buildServer();
    const started = await start(app, "other@example.com");
    expect(started.statusCode).toBe(200);
    expect(JSON.stringify(started.json())).not.toContain(OTHER);
    expect(started.json().emailMasked).not.toBe("other@example.com");
    await app.close();
  });

  it("reports that an existing unconfirmed address still needs a code", async () => {
    mocks.users.get(USER).recovery_email = EMAIL;
    const app = await buildServer();
    const status = await app.inject({
      method: "GET",
      url: "/v1/recovery/email/status",
      headers: auth,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ verified: false, needsConfirmation: true });
    expect(status.json().recoveryEmailMasked).not.toBe(EMAIL);
    await app.close();
  });

  it("binds the challenge to the exact address", async () => {
    const app = await buildServer();
    const started = await start(app);
    expect(mocks.challenges.get(started.json().challengeId).email_hash).toBe(hashEmailForRateLimit(EMAIL));
    await app.close();
  });
});
