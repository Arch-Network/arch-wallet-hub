import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /recovery/email/init must offer every wallet /signin can open, and
 * still the passkey wallets registered to recovery_email. Root-org rows
 * and rows with no Turnkey root user stay out. An unknown email is 200
 * with an empty list, and a matched user with nothing to offer logs
 * skip counts without the address.
 */

const ROOT = "root-org";
const APP = "app";
const EMAIL = "ada.wallet@example.com";

const mocks = vi.hoisted(() => {
  const users: any[] = [];
  const resources: any[] = [];
  const identities: any[] = [];
  const challenges = new Map<string, any>();
  let seq = 0;
  const norm = (email: string) => email.trim().toLowerCase();
  const personOf = (u: any) => ({
    id: u.id,
    external_user_id: u.external_user_id,
    primary_email: u.primary_email,
    email_verified_at: u.email_verified_at,
    recovery_email: u.recovery_email,
    created_at: u.created_at,
  });
  const withExternal = (row: any) => {
    const user = users.find((u) => u.id === row.user_id);
    return { ...row, external_user_id: user?.external_user_id ?? null };
  };
  return {
    users,
    resources,
    identities,
    challenges,
    auditEvent: vi.fn(async () => undefined),
    countRecentChallenges: vi.fn(async () => 0),
    reset() {
      users.length = 0;
      resources.length = 0;
      identities.length = 0;
      challenges.clear();
      seq = 0;
    },
    findUsersByRecoveryEmail: vi.fn(async (_c: unknown, p: { appId: string; email: string }) =>
      users.filter(
        (u) => u.app_id === p.appId && u.recovery_email && norm(u.recovery_email) === norm(p.email),
      ),
    ),
    listTurnkeyResourcesForUserForApp: vi.fn(async (_c: unknown, p: { appId: string; userId: string }) =>
      resources.filter((r) => r.app_id === p.appId && r.user_id === p.userId),
    ),
    findEmailWalletByVerifiedEmail: vi.fn(async (_c: unknown, p: { appId: string; email: string }) => {
      const row = resources.find(
        (r) => r.app_id === p.appId && r.verified_email && norm(r.verified_email) === norm(p.email),
      );
      return row ? withExternal(row) : null;
    }),
    findEmailWalletByRecoveryEmail: vi.fn(
      async (_c: unknown, p: { appId: string; email: string; rootOrganizationId: string }) => {
        const email = norm(p.email);
        const matches = resources
          .filter((r) => {
            const user = users.find((u) => u.id === r.user_id && u.app_id === r.app_id);
            if (!user || user.app_id !== p.appId) return false;
            if (!user.recovery_email || norm(user.recovery_email) !== email) return false;
            if (r.auth_method !== "email") return false;
            if (r.organization_id === p.rootOrganizationId) return false;
            if (!r.turnkey_root_user_id || !r.default_address || !r.default_public_key_hex) return false;
            if (r.verified_email) return false;
            if (resources.some((o) => o.user_id === r.user_id && o.id !== r.id)) return false;
            return true;
          })
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        return matches[0] ? withExternal(matches[0]) : null;
      },
    ),
    getPersonByVerifiedEmail: vi.fn(async (_c: unknown, p: { appId: string; email: string }) => {
      const user = users.find(
        (u) =>
          u.app_id === p.appId &&
          u.primary_email &&
          norm(u.primary_email) === norm(p.email) &&
          u.email_verified_at,
      );
      return user ? personOf(user) : null;
    }),
    getIdentity: vi.fn(async (_c: unknown, p: { appId: string; kind: string; subject: string }) =>
      identities.find((i) => i.app_id === p.appId && i.kind === p.kind && i.subject === p.subject) ?? null,
    ),
    getPerson: vi.fn(async (_c: unknown, p: { appId: string; userId: string }) => {
      const user = users.find((u) => u.app_id === p.appId && u.id === p.userId);
      return user ? personOf(user) : null;
    }),
    insertRecoveryChallenge: vi.fn(async (_c: unknown, p: any) => {
      const row = {
        id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
        app_id: p.appId,
        email_hash: p.emailHash,
        candidates: p.candidates,
        status: "pending",
        attempts: 0,
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + p.ttlMs).toISOString(),
        consumed_at: null,
        otp_id: p.otpId ?? null,
      };
      challenges.set(row.id, row);
      return structuredClone(row);
    }),
    getRecoveryChallenge: vi.fn(async (_c: unknown, p: { appId: string; id: string }) => {
      const row = challenges.get(p.id);
      return row && row.app_id === p.appId ? structuredClone(row) : null;
    }),
    getRecoveryChallengeForUpdate: vi.fn(async (_c: unknown, p: { appId: string; id: string }) => {
      const row = challenges.get(p.id);
      return row && row.app_id === p.appId ? structuredClone(row) : null;
    }),
    updateRecoveryChallengeCandidates: vi.fn(async (_c: unknown, p: { id: string; candidates: unknown }) => {
      const row = challenges.get(p.id);
      row.candidates = p.candidates;
      return structuredClone(row);
    }),
    incrementRecoveryAttemptIfUnderCap: vi.fn(async (_c: unknown, p: { id: string; maxAttempts: number }) => {
      const row = challenges.get(p.id);
      if (!row || row.status !== "pending" || row.attempts >= p.maxAttempts) return null;
      row.attempts += 1;
      return structuredClone(row);
    }),
    markRecoveryChallengeStatus: vi.fn(async (_c: unknown, p: { id: string; status: string }) => {
      challenges.get(p.id).status = p.status;
    }),
    turnkey: {
      initOtpAuth: vi.fn(async () => ({
        otpId: "otp-1",
        activityId: "act-start",
        submitElapsedMs: 1,
        pollElapsedMs: 1,
        pollAttempts: 1,
      })),
      otpAuth: vi.fn(async () => ({
        credentialBundle: "bundle-1",
        activityId: "act-verify",
        apiKeyId: "api-key-1",
      })),
      initOtp: vi.fn(),
      verifyOtp: vi.fn(),
      otpLogin: vi.fn(),
    },
  };
});

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: any) => Promise<unknown>) => {
    const client = {
      query: async (sql: string, params?: any[]) => {
        if (String(sql).includes("UPDATE recovery_challenges SET candidates")) {
          const row = mocks.challenges.get(params?.[0]);
          if (row) row.candidates = JSON.parse(params?.[1]);
        }
        return { rows: [], rowCount: 1 };
      },
    };
    return cb(client);
  },
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: mocks.auditEvent }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  findUsersByRecoveryEmail: mocks.findUsersByRecoveryEmail,
}));
vi.mock("../../db/queries.js", async (orig) => ({
  ...(await orig<typeof import("../../db/queries.js")>()),
  findEmailWalletByVerifiedEmail: mocks.findEmailWalletByVerifiedEmail,
  findEmailWalletByRecoveryEmail: mocks.findEmailWalletByRecoveryEmail,
  listTurnkeyResourcesForUserForApp: mocks.listTurnkeyResourcesForUserForApp,
}));
vi.mock("../../db/identities.js", async (orig) => ({
  ...(await orig<typeof import("../../db/identities.js")>()),
  getPersonByVerifiedEmail: mocks.getPersonByVerifiedEmail,
  getIdentity: mocks.getIdentity,
  getPerson: mocks.getPerson,
}));
vi.mock("../../db/recovery.js", async (orig) => ({
  ...(await orig<typeof import("../../db/recovery.js")>()),
  countRecentChallenges: mocks.countRecentChallenges,
  insertRecoveryChallenge: mocks.insertRecoveryChallenge,
  getRecoveryChallenge: mocks.getRecoveryChallenge,
  getRecoveryChallengeForUpdate: mocks.getRecoveryChallengeForUpdate,
  updateRecoveryChallengeCandidates: mocks.updateRecoveryChallengeCandidates,
  incrementRecoveryAttemptIfUnderCap: mocks.incrementRecoveryAttemptIfUnderCap,
  markRecoveryChallengeStatus: mocks.markRecoveryChallengeStatus,
}));

import { registerRecoveryRoutes } from "../recovery.js";

function seedUser(overrides: Record<string, unknown> = {}) {
  const row = {
    id: "user-1",
    app_id: APP,
    external_user_id: "usr_1",
    recovery_email: EMAIL,
    primary_email: null as string | null,
    email_verified_at: null as string | null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
  mocks.users.push(row);
  return row;
}

function seedResource(overrides: Record<string, unknown> = {}) {
  const row = {
    id: "res-1",
    app_id: APP,
    user_id: "user-1",
    organization_id: "sub-org-1",
    turnkey_root_user_id: "root-user-1" as string | null,
    wallet_id: "wallet-1",
    default_address: "tb1p-address-aaaa" as string | null,
    default_public_key_hex: "02" + "ab".repeat(32),
    auth_method: "email" as "passkey" | "email" | "oauth" | null,
    verified_email: null as string | null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
  mocks.resources.push(row);
  return row;
}

async function buildServer(logged?: Array<Record<string, unknown>>) {
  const app = Fastify({
    logger: logged
      ? { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } }
      : false,
  });
  app.decorate("config", { TURNKEY_ORGANIZATION_ID: ROOT } as never);
  app.decorate("idTokenSigner", {} as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: APP, apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  await app.register(registerRecoveryRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

const init = (app: Awaited<ReturnType<typeof buildServer>>, email = EMAIL) =>
  app.inject({ method: "POST", url: "/v1/recovery/email/init", payload: { email } });

describe("recovery init candidates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
    mocks.countRecentChallenges.mockResolvedValue(0);
  });

  it("returns an oauth wallet later pinned by email sign-in, and still the passkey, then opens it via start and verify", async () => {
    const app = await buildServer();
    seedUser({ primary_email: EMAIL, email_verified_at: "2026-06-01T00:00:00Z" });
    seedResource({
      id: "google-res",
      auth_method: "oauth",
      organization_id: "google-sub",
      turnkey_root_user_id: "google-root",
      wallet_id: "google-wallet",
      default_address: "tb1p-google-addr",
      verified_email: EMAIL,
    });
    seedResource({
      id: "passkey-res",
      auth_method: "passkey",
      organization_id: "passkey-sub",
      turnkey_root_user_id: "passkey-root",
      wallet_id: "passkey-wallet",
      default_address: "tb1p-pass-addr",
      verified_email: null,
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const byId = Object.fromEntries(body.candidates.map((c: { resourceId: string }) => [c.resourceId, c]));
    expect(byId["google-res"]).toMatchObject({ authMethod: "email" });
    expect(byId["passkey-res"]).toMatchObject({ authMethod: "passkey" });
    expect(body.candidates).toHaveLength(2);

    const google = byId["google-res"];
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/start",
      payload: { challengeId: body.challengeId, candidateToken: google.candidateToken, email: EMAIL },
    });
    expect(started.statusCode).toBe(200);
    expect(mocks.turnkey.initOtpAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "google-sub",
        userId: "google-root",
        contact: EMAIL,
      }),
    );

    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/verify",
      payload: {
        challengeId: body.challengeId,
        candidateToken: google.candidateToken,
        code: "123456",
        ephemeralPublicKey: "04" + "bb".repeat(64),
      },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json()).toMatchObject({
      credentialBundle: "bundle-1",
      organizationId: "google-sub",
      resourceId: "google-res",
      authMethod: "email",
    });
    await app.close();
  });

  it("returns a wallet pinned by a verified identity when that person's recovery email differs", async () => {
    const app = await buildServer();
    seedUser({
      id: "ident-user",
      external_user_id: "usr_ident",
      recovery_email: "other.person@example.com",
    });
    seedResource({
      id: "ident-res",
      user_id: "ident-user",
      organization_id: "ident-sub",
      turnkey_root_user_id: "ident-root",
      auth_method: "oauth",
      default_address: "tb1p-ident-addr",
      verified_email: null,
    });
    mocks.identities.push({
      app_id: APP,
      user_id: "ident-user",
      kind: "email",
      subject: EMAIL,
      verified_at: "2026-06-01T00:00:00Z",
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([
      expect.objectContaining({ resourceId: "ident-res", authMethod: "email" }),
    ]);
    await app.close();
  });

  it("does not offer a wallet whose recovery email is still pending", async () => {
    const app = await buildServer();
    seedUser({ recovery_email: null });
    seedResource({
      id: "passkey-res",
      auth_method: "passkey",
      organization_id: "passkey-sub",
      default_address: "tb1p-pass-addr",
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([]);
    const challengeId = res.json().challengeId as string;
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/start",
      payload: { challengeId, candidateToken: "none", email: EMAIL },
    });
    const startedV2 = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/start",
      payload: { challengeId, candidateToken: "none", email: EMAIL },
    });
    expect(started.statusCode).toBeGreaterThanOrEqual(400);
    expect(startedV2.statusCode).toBeGreaterThanOrEqual(400);
    expect(mocks.turnkey.initOtpAuth).not.toHaveBeenCalled();
    expect(mocks.turnkey.initOtp).not.toHaveBeenCalled();
    await app.close();
  });

  it("keeps passkey recovery via recovery_email", async () => {
    const app = await buildServer();
    seedUser();
    seedResource({
      id: "passkey-res",
      auth_method: "passkey",
      organization_id: "passkey-sub",
      default_address: "tb1p-pass-addr",
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([
      expect.objectContaining({ resourceId: "passkey-res", authMethod: "passkey" }),
    ]);
    await app.close();
  });

  it("excludes root-org rows and rows missing a Turnkey root user", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = await buildServer(logged);
    seedUser();
    seedResource({ id: "root-row", organization_id: ROOT, auth_method: "email" });
    seedResource({
      id: "noroot",
      organization_id: "sub-missing",
      turnkey_root_user_id: null,
      auth_method: "email",
    });
    seedResource({
      id: "passkey-res",
      auth_method: "passkey",
      organization_id: "passkey-sub",
      default_address: "tb1p-pass-addr",
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates.map((c: { resourceId: string }) => c.resourceId)).toEqual(["passkey-res"]);

    mocks.resources.length = 0;
    seedResource({
      id: "pinned-root",
      organization_id: ROOT,
      verified_email: EMAIL,
      auth_method: "email",
    });
    mocks.users[0].recovery_email = "other.person@example.com";
    const rooted = await init(app);
    expect(rooted.statusCode).toBe(200);
    expect(rooted.json().candidates).toEqual([]);
    const noCandidates = logged.filter((l) => l.msg === "recovery.init.no_candidates");
    expect(noCandidates.at(-1)).toMatchObject({
      matchedUsers: 0,
      candidateCount: 0,
      skipped: { rootOrg: 1, oauth: 0, missingRootUser: 0, missingUser: 0 },
    });

    mocks.resources.length = 0;
    mocks.users[0].recovery_email = EMAIL;
    seedResource({ id: "only-noroot", turnkey_root_user_id: null, auth_method: "passkey" });
    const missing = await init(app);
    expect(missing.statusCode).toBe(200);
    expect(missing.json().candidates).toEqual([]);
    const noOtp = logged.filter((l) => l.msg === "recovery.init.no_otp_capable_candidates");
    expect(noOtp.at(-1)).toMatchObject({
      matchedUsers: 1,
      skipped: expect.objectContaining({ missingRootUser: 1 }),
    });
    expect(JSON.stringify(logged)).not.toContain(EMAIL);
    await app.close();
  });

  it("logs why a matched user produced no candidates, without the email", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = await buildServer(logged);
    seedUser();
    seedResource({ id: "root-row", organization_id: ROOT, auth_method: "passkey" });
    seedResource({
      id: "oauth-row",
      organization_id: "oauth-sub",
      auth_method: "oauth",
      verified_email: null,
    });

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([]);
    expect(logged.find((l) => l.msg === "recovery.init.no_candidates")).toMatchObject({
      matchedUsers: 1,
      candidateCount: 0,
      skipped: { rootOrg: 1, oauth: 1, missingRootUser: 0, missingUser: 0 },
    });
    expect(JSON.stringify(logged)).not.toContain(EMAIL);
    expect(JSON.stringify(mocks.auditEvent.mock.calls)).not.toContain(EMAIL);
    await app.close();
  });

  it("returns 200 and an empty list for an unknown email", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = await buildServer(logged);
    const res = await init(app, "nobody@example.com");
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain("nobody@example.com");
    expect(mocks.turnkey.initOtpAuth).not.toHaveBeenCalled();
    await app.close();
  });

  it("keeps the init rate limit as an empty 200 and does not look wallets up", async () => {
    const app = await buildServer();
    seedUser();
    seedResource();
    mocks.countRecentChallenges.mockResolvedValueOnce(10);

    const res = await init(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates).toEqual([]);
    expect(mocks.findUsersByRecoveryEmail).not.toHaveBeenCalled();
    expect(mocks.findEmailWalletByVerifiedEmail).not.toHaveBeenCalled();
    await app.close();
  });

  it("redacts emails in Turnkey start and verify errors", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = await buildServer(logged);
    seedUser();
    seedResource({ auth_method: "email", verified_email: EMAIL });

    const opened = await init(app);
    const candidate = opened.json().candidates[0];
    mocks.turnkey.initOtpAuth.mockRejectedValueOnce(
      new Error(`Turnkey error 3: Max number of OTPs have been initiated for ${EMAIL}`),
    );
    const started = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/start",
      payload: { challengeId: opened.json().challengeId, candidateToken: candidate.candidateToken, email: EMAIL },
    });
    expect(started.statusCode).toBe(500);

    mocks.turnkey.initOtpAuth.mockResolvedValueOnce({
      otpId: "otp-2",
      activityId: "act-2",
      submitElapsedMs: 1,
      pollElapsedMs: 1,
      pollAttempts: 1,
    });
    const startedOk = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/start",
      payload: { challengeId: opened.json().challengeId, candidateToken: candidate.candidateToken, email: EMAIL },
    });
    expect(startedOk.statusCode).toBe(200);
    mocks.turnkey.otpAuth.mockRejectedValueOnce(
      new Error(`Turnkey error 3: could not reach email ${EMAIL}`),
    );
    const verified = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/verify",
      payload: {
        challengeId: opened.json().challengeId,
        candidateToken: candidate.candidateToken,
        code: "123456",
        ephemeralPublicKey: "04" + "cc".repeat(64),
      },
    });
    expect(verified.statusCode).toBe(401);

    const dumped = JSON.stringify(logged) + JSON.stringify(mocks.auditEvent.mock.calls);
    expect(dumped).not.toContain(EMAIL);
    expect(dumped).toContain("a****t@example.com");
    await app.close();
  });
});
