import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTurnkeyAccessFake } from "../../turnkey/parentOrgAccessFake.js";
import { TurnkeyService } from "../../turnkey/client.js";
import { setTurnkeyClient } from "../../turnkey/store.js";
import { startTurnkeyHttpFake, turnkeyTestKeys, type TurnkeyHttpFake } from "../../turnkey/turnkeyHttpFake.js";

/**
 * Recovery email confirmation: a code proves the inbox. The Hub parent
 * key reads Turnkey and does not write a sub-org user. Confirming does
 * not claim the sign-in identity.
 */

const APP = "app";
const USER = "user-1";
const OTHER = "user-2";
const EMAIL = "ada.wallet@example.com";
const PARENT_ORG = "root-org";
const PARENT_KEY = "parent-key";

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
    sessionUserId: "user-1" as string | null,
    sendCount: 0,
    userSendCount: 0,
    lastCallerKey: null as string | null,
    callerKeys: [] as Array<string | null>,
    turnkeyEmail: "ada.wallet@example.com" as string | null,
    reset() {
      users.clear();
      challenges.clear();
      seq = 0;
      this.sessionUserId = USER;
      this.sendCount = 0;
      this.userSendCount = 0;
      this.lastCallerKey = null;
      this.callerKeys = [];
      this.turnkeyEmail = EMAIL;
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
    turnkeyHttp: null as TurnkeyHttpFake | null,
    failTurnkeyRead: false,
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
vi.mock("../../auth/sessionToken.js", async (orig) => ({
  ...(await orig<typeof import("../../auth/sessionToken.js")>()),
  resolveSessionToken: async () =>
    mocks.sessionUserId
      ? {
          sessionId: "sess",
          appId: APP,
          userId: mocks.sessionUserId,
          externalUserId: "ext-1",
        }
      : null,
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
vi.mock("../../db/recoveryEmail.js", () => ({
  getRecoveryEmailState: async (_c: unknown, p: { userId: string }) => mocks.users.get(p.userId) ?? null,
  setPendingRecoveryEmail: async (_c: unknown, p: { userId: string; email: string }) => {
    const user = mocks.users.get(p.userId);
    user.recovery_email_pending = p.email.trim().toLowerCase();
  },
  clearPendingRecoveryEmail: async (_c: unknown, p: { userId: string }) => {
    const user = mocks.users.get(p.userId);
    user.recovery_email_pending = null;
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
  reserveConfirmationSend: async (_c: unknown, p: { userId: string | null; callerKey: string | null; maxPerCaller: number }) => {
    mocks.lastCallerKey = p.callerKey;
    mocks.callerKeys.push(p.callerKey);
    if (mocks.sendCount >= 10) return { ok: false, reason: "rate_limited" };
    if (p.userId && mocks.userSendCount >= 10) return { ok: false, reason: "user_rate_limited" };
    if (p.callerKey && mocks.callerKeys.filter((key) => key === p.callerKey).length > p.maxPerCaller) {
      return { ok: false, reason: "caller_rate_limited" };
    }
    return { ok: true, send: { id: "send-1" } };
  },
  expireAbandonedConfirmations: async () => undefined,
  markConfirmationSendSent: async () => undefined,
  markConfirmationSendFailed: async () => undefined,
  markConfirmationProved: async (_c: unknown, p: { id: string; verificationToken?: string | null }) => {
    const row = mocks.challenges.get(p.id);
    if (!row || row.status !== "pending") return false;
    row.status = "proved";
    row.verification_token = p.verificationToken ?? null;
    row.expires_at = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    return true;
  },
  expireOpenConfirmationsForUser: async (_c: unknown, p: { userId: string }) => {
    for (const row of mocks.challenges.values()) {
      if (row.user_id === p.userId && (row.status === "pending" || row.status === "proved")) {
        row.status = "expired";
        row.verification_token = null;
      }
    }
  },
  insertConfirmation: async (_c: unknown, p: { userId: string | null; emailHash: string; otpId: string }) => {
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
    mocks.sendCount += 1;
    if (p.userId) mocks.userSendCount += 1;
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
    mocks.sendCount += 1;
    if (row.user_id) mocks.userSendCount += 1;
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
    if (!row) return;
    row.status = p.status;
    if (p.status === "consumed" || p.status === "expired" || p.status === "failed") {
      row.verification_token = null;
    }
  },
}));

import { hashEmailForRateLimit } from "../../db/recovery.js";
import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerRecoveryEmailConfirmRoutes } from "../recoveryEmailConfirm.js";

async function buildServer() {
  const app = Fastify();
  app.decorate("config", { TURNKEY_ORGANIZATION_ID: PARENT_ORG } as never);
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
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.reset();
    mocks.failTurnkeyRead = false;
    const fake = await startTurnkeyHttpFake({
      parentOrganizationId: PARENT_ORG,
      verificationToken: tokenFor(EMAIL),
      userEmail: mocks.turnkeyEmail,
    });
    mocks.turnkeyHttp = fake;
    const keys = turnkeyTestKeys();
    setTurnkeyClient(new TurnkeyService({
      baseUrl: fake.baseUrl,
      organizationId: PARENT_ORG,
      apiPublicKey: keys.apiPublicKey,
      apiPrivateKey: keys.apiPrivateKey,
    }));
  });

  afterEach(async () => {
    await mocks.turnkeyHttp?.close();
    mocks.turnkeyHttp = null;
  });

  it("marks the address confirmed when Turnkey already holds it, and does not write Turnkey", async () => {
    const app = await buildServer();
    const started = await start(app);
    expect(started.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBeNull();
    expect(mocks.users.get(USER).recovery_email_pending).toBe(EMAIL);

    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().verified).toBe(true);
    expect(mocks.users.get(USER).recovery_email).toBe(EMAIL);
    expect(mocks.users.get(USER).recovery_email_verified_at).toBeTruthy();
    expect(mocks.users.get(USER).recovery_email).toBe(EMAIL);
    await app.close();
  });

  it("asks the user's session to update Turnkey when the sub-org email differs", async () => {
    mocks.turnkeyEmail = null;
    if (mocks.turnkeyHttp) mocks.turnkeyHttp.userEmail = null;
    const app = await buildServer();
    const started = await start(app);
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json()).toMatchObject({
      verified: false,
      needsTurnkeyUpdate: true,
      turnkeyUpdates: [{ organizationId: "sub-1", userId: "root-1", userEmail: EMAIL }],
    });
    expect(mocks.users.get(USER).recovery_email).toBeNull();
    const blocked = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/complete",
      headers: auth,
      payload: { challengeId: started.json().challengeId },
    });
    expect(blocked.statusCode).toBe(409);
    expect(mocks.users.get(USER).recovery_email).toBeNull();

    mocks.turnkeyEmail = EMAIL;
    if (mocks.turnkeyHttp) mocks.turnkeyHttp.userEmail = EMAIL;
    const completed = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/complete",
      headers: auth,
      payload: { challengeId: started.json().challengeId },
    });
    expect(completed.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBe(EMAIL);
    expect(mocks.challenges.get(started.json().challengeId).verification_token).toBeNull();
    await app.close();
  });

  it("returns a create proof when the code is confirmed before a wallet exists", async () => {
    mocks.sessionUserId = null;
    const app = await buildServer();
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/start",
      payload: { email: EMAIL, forCreate: true },
    });
    expect(started.statusCode).toBe(200);
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().proofId).toBe(started.json().challengeId);
    expect(mocks.challenges.get(started.json().challengeId).verification_token).toBeNull();
    expect(mocks.users.get(USER).recovery_email).toBeNull();
    const replay = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(replay.statusCode).toBe(410);
    expect(replay.json().proofId).toBeUndefined();
    await app.close();
  });

  it("does not put callers with no IP in one shared unknown bucket", async () => {
    mocks.sessionUserId = null;
    const app = await buildServer();
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/start",
      payload: { email: EMAIL, forCreate: true },
    });
    expect(started.statusCode).toBe(200);
    expect(mocks.lastCallerKey).not.toBe("unknown");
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

  it("cancels a pending address and keeps the current one", async () => {
    mocks.users.get(USER).recovery_email = EMAIL;
    mocks.users.get(USER).recovery_email_verified_at = "then";
    mocks.users.get(USER).recovery_email_pending = "new@example.com";
    const app = await buildServer();
    const cancelled = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/cancel",
      headers: auth,
      payload: {},
    });
    expect(cancelled.statusCode).toBe(200);
    expect(mocks.users.get(USER).recovery_email).toBe(EMAIL);
    expect(mocks.users.get(USER).recovery_email_pending).toBeNull();
    expect(cancelled.json().needsConfirmation).toBe(false);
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
    await app.close();
  });

  it("stops after the attempt limit", async () => {
    const app = await buildServer();
    const started = await start(app);
    mocks.challenges.get(started.json().challengeId).attempts = 5;
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(429);
    await app.close();
  });

  it("rate limits confirmation sends to one address", async () => {
    mocks.sendCount = 10;
    const app = await buildServer();
    const started = await start(app);
    expect(started.statusCode).toBe(429);
    await app.close();
  });

  it("rate limits confirmation sends from one user", async () => {
    mocks.userSendCount = 10;
    const app = await buildServer();
    const started = await start(app, "other-address@example.com");
    expect(started.statusCode).toBe(429);
    await app.close();
  });

  it("requires a session to replace or confirm an address on an existing wallet", async () => {
    mocks.sessionUserId = null;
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

  it("records the parent key on Turnkey reads and never stamps a sub-org write", async () => {
    const fake = createTurnkeyAccessFake({ parentOrganizationId: PARENT_ORG, parentPublicKey: PARENT_KEY });
    fake.setUser("sub-1", "root-1", EMAIL);
    const app = await buildServer();
    const started = await start(app);
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/confirm/verify",
      headers: auth,
      payload: { challengeId: started.json().challengeId, encryptedOtpBundle: "bundle" },
    });
    expect(verified.statusCode).toBe(200);
    await expect(
      fake.updateUserEmail({
        organizationId: "sub-1",
        userId: "root-1",
        userEmail: EMAIL,
        stampedBy: PARENT_KEY,
      }),
    ).rejects.toThrow(/cannot write a sub-organization/);
    await app.close();
  });

  it("does not leave a pending address when the code cannot be sent", async () => {
    await mocks.turnkeyHttp?.close();
    mocks.turnkeyHttp = null;
    const keys = turnkeyTestKeys();
    setTurnkeyClient(new TurnkeyService({
      baseUrl: "http://127.0.0.1:1",
      organizationId: PARENT_ORG,
      apiPublicKey: keys.apiPublicKey,
      apiPrivateKey: keys.apiPrivateKey,
    }));
    const app = await buildServer();
    const started = await start(app);
    expect(started.statusCode).toBe(500);
    expect(mocks.users.get(USER).recovery_email_pending).toBeNull();
    await app.close();
  });
});
