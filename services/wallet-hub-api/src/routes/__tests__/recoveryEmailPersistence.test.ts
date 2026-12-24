import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Wallet creation stores a submitted email as pending, and only after
 * the Turnkey sub-org exists. A failed create leaves the previous
 * recovery address and pending address exactly as they were.
 */

const USER_ID = "user-1";

const mocks = vi.hoisted(() => {
  const db = { recoveryEmail: null as string | null, pendingEmail: null as string | null, resources: [] as unknown[] };
  return {
    db,
    setPendingRecoveryEmail: vi.fn(async (_c: unknown, p: { email: string }) => {
      db.pendingEmail = p.email.trim().toLowerCase();
    }),
    activateConfirmedRecoveryEmail: vi.fn(async (_c: unknown, p: { email: string }) => {
      db.recoveryEmail = p.email.trim().toLowerCase();
      db.pendingEmail = null;
      return true;
    }),
    findCreateProof: vi.fn(async (): Promise<{ id: string; created_wallet: Record<string, unknown> | null }> => ({ id: "proof-1", created_wallet: null })),
    reserveCreateProof: vi.fn(async (): Promise<{ id: string; created_wallet: Record<string, unknown> | null }> => ({ id: "proof-1", created_wallet: null })),
    recordReservedCreateWallet: vi.fn(async () => undefined),
    consumeReservedCreateProof: vi.fn(async () => ({ id: "proof-1" })),
    releaseCreateProof: vi.fn(async () => undefined),
    consumeCreateProof: vi.fn(async () => ({ id: "proof-1" })),
    insertTurnkeyResource: vi.fn(async (_c: unknown, p: any) => {
      db.resources.push(p);
      return { id: "resource-1", ...p };
    }),
    turnkey: {
      createSubOrganizationWithWallet: vi.fn(async (): Promise<any> => created()),
      createSubOrganizationWithEmailWallet: vi.fn(async (): Promise<any> => created()),
      getWalletAccountsForOrganization: vi.fn(async () => ({
        accounts: [{ address: "tb1p-new", publicKey: "02" + "aa".repeat(32) }],
      })),
    },
  };

  function created() {
    return {
      subOrganizationId: "sub-org-1",
      rootUserId: "root-user-1",
      walletId: "wallet-1",
      addresses: ["tb1p-new"],
      activityId: "activity-1",
    };
  }
});

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
// Snapshot/restore so a throwing callback behaves like a rolled-back tx.
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => {
    const snapshot = {
      recoveryEmail: mocks.db.recoveryEmail,
      pendingEmail: mocks.db.pendingEmail,
      resources: [...mocks.db.resources],
    };
    try {
      return await cb({});
    } catch (err) {
      mocks.db.recoveryEmail = snapshot.recoveryEmail;
      mocks.db.pendingEmail = snapshot.pendingEmail;
      throw err;
    }
  },
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../idempotency/idempotency.js", async (orig) => ({
  ...(await orig<typeof import("../../idempotency/idempotency.js")>()),
  consumeIdempotencyKey: async () => ({ kind: "created", row: { id: "idem-1" } }),
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  userHasCredentials: async () => false,
  getOrCreateUserByExternalId: async () => ({ id: USER_ID }),
}));
vi.mock("../../db/recoveryEmail.js", () => ({
  setPendingRecoveryEmail: mocks.setPendingRecoveryEmail,
  activateConfirmedRecoveryEmail: mocks.activateConfirmedRecoveryEmail,
  recordProvedRecoveryEmail: async () => undefined,
  findCreateProof: mocks.findCreateProof,
  reserveCreateProof: mocks.reserveCreateProof,
  recordReservedCreateWallet: mocks.recordReservedCreateWallet,
  consumeReservedCreateProof: mocks.consumeReservedCreateProof,
  releaseCreateProof: mocks.releaseCreateProof,
  consumeCreateProof: mocks.consumeCreateProof,
}));
vi.mock("../../db/identities.js", () => ({
  claimEmailIdentity: async () => ({ ok: true }),
  setVerifiedPrimaryEmail: async () => true,
}));
vi.mock("../../recovery/signInWallet.js", () => ({
  resolveExistingSignInWallet: async () => ({ wallet: null, verifiedPerson: null }),
}));
vi.mock("../../db/recovery.js", async (orig) => ({
  ...(await orig<typeof import("../../db/recovery.js")>()),
  hashEmailForRateLimit: (email: string) => email.trim().toLowerCase(),
}));
vi.mock("../../db/queries.js", async (orig) => ({
  ...(await orig<typeof import("../../db/queries.js")>()),
  insertTurnkeyResource: mocks.insertTurnkeyResource,
  markIdempotencySucceeded: async () => undefined,
  markIdempotencyFailed: async () => undefined,
  lockEmailWallets: async () => undefined,
  pinVerifiedEmail: async () => undefined,
}));

import { getEnv } from "../../config/env.js";
import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerTurnkeyRoutes } from "../turnkey.js";

async function buildServer({ emailWalletCreateEnabled = true } = {}) {
  const app = Fastify();
  app.decorate("config", {
    TURNKEY_ORGANIZATION_ID: "root-org",
    SESSION_ENFORCED_ROUTES: "",
    EMAIL_WALLET_CREATE_ENABLED: emailWalletCreateEnabled,
  } as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: "app", apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  await app.register(registerSessionAuth);
  await app.register(registerTurnkeyRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

const routes = [
  {
    name: "/turnkey/email-wallets",
    url: "/v1/turnkey/email-wallets",
    create: () => mocks.turnkey.createSubOrganizationWithEmailWallet,
    payload: { externalUserId: "ext-1", userEmail: "New@Example.com", confirmationId: "11111111-1111-4111-8111-000000000001" },
  },
  {
    name: "/turnkey/passkey-wallets",
    url: "/v1/turnkey/passkey-wallets",
    create: () => mocks.turnkey.createSubOrganizationWithWallet,
    payload: {
      externalUserId: "ext-1",
      userEmail: "New@Example.com",
      passkey: { challenge: "Y2hhbGxlbmdl", attestation: {} },
    },
  },
] as const;

describe.each(routes)("$name recovery email persistence", ({ url, create, payload }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.recoveryEmail = null;
    mocks.db.pendingEmail = null;
    mocks.db.resources = [];
  });

  const post = async () => {
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url,
      headers: { "idempotency-key": "idem-key" },
      payload,
    });
    await app.close();
    return res;
  };

  it("leaves a previous recovery_email unchanged when the Turnkey create fails", async () => {
    mocks.db.recoveryEmail = "previous@example.com";
    create().mockRejectedValueOnce(new Error("turnkey create failed"));
    const res = await post();
    expect(res.statusCode).toBe(500);
    expect(mocks.db.recoveryEmail).toBe("previous@example.com");
    expect(mocks.db.pendingEmail).toBeNull();
    expect(mocks.setPendingRecoveryEmail).not.toHaveBeenCalled();
  });

  it("leaves a null recovery_email null when the Turnkey create fails", async () => {
    create().mockRejectedValueOnce(new Error("turnkey create failed"));
    const res = await post();
    expect(res.statusCode).toBe(500);
    expect(mocks.db.recoveryEmail).toBeNull();
    expect(mocks.db.pendingEmail).toBeNull();
    expect(mocks.setPendingRecoveryEmail).not.toHaveBeenCalled();
  });

  it("rolls the pending email back with the resource insert if persisting fails", async () => {
    mocks.db.recoveryEmail = "previous@example.com";
    mocks.insertTurnkeyResource.mockRejectedValueOnce(new Error("insert failed"));
    const res = await post();
    expect(res.statusCode).toBe(500);
    expect(mocks.db.recoveryEmail).toBe("previous@example.com");
    expect(mocks.db.pendingEmail).toBeNull();
  });

  it("stores the address as pending and leaves the active recovery email unchanged", async () => {
    mocks.db.recoveryEmail = "previous@example.com";
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(mocks.db.resources).toHaveLength(1);
    expect(create()).toHaveBeenCalledTimes(1);
    const createdArg = (create().mock.calls as unknown as Array<[{ rootUser?: { userEmail?: string } }]>)[0]?.[0];
    if (url.includes("email-wallets")) {
      expect(createdArg?.rootUser?.userEmail).toBe("new@example.com");
      expect(mocks.db.recoveryEmail).toBe("new@example.com");
    } else {
      expect(createdArg?.rootUser?.userEmail).toBeUndefined();
      expect(mocks.db.recoveryEmail).toBe("previous@example.com");
      expect(mocks.db.pendingEmail).toBe("new@example.com");
    }
  });
});

describe("passkey create with a confirmation proof", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.recoveryEmail = null;
    mocks.db.pendingEmail = null;
    mocks.db.resources = [];
  });

  it("writes the proved address on the new sub-org", async () => {
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/passkey-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload: {
        ...routes[1].payload,
        confirmationId: "11111111-1111-4111-8111-000000000001",
      },
    });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(mocks.reserveCreateProof).toHaveBeenCalled();
    expect(mocks.consumeReservedCreateProof).toHaveBeenCalled();
    const createdArg = (mocks.turnkey.createSubOrganizationWithWallet.mock.calls as unknown as Array<[{ rootUser?: { userEmail?: string } }]>)[0]?.[0];
    expect(createdArg?.rootUser?.userEmail).toBe("new@example.com");
    expect(mocks.db.recoveryEmail).toBe("new@example.com");
  });
});

describe("email create resume", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.recoveryEmail = null;
    mocks.db.pendingEmail = null;
    mocks.db.resources = [];
  });

  it("fetches wallet accounts again when the saved public key is null", async () => {
    mocks.findCreateProof.mockResolvedValueOnce({
      id: "proof-1",
      created_wallet: {
        subOrganizationId: "sub-org-1",
        rootUserId: "root-user-1",
        walletId: "wallet-1",
        addresses: ["tb1p-new"],
        activityId: "activity-1",
        defaultAddress: "tb1p-new",
        defaultPublicKeyHex: null,
      },
    });
    mocks.reserveCreateProof.mockResolvedValueOnce({
      id: "proof-1",
      created_wallet: {
        subOrganizationId: "sub-org-1",
        rootUserId: "root-user-1",
        walletId: "wallet-1",
        addresses: ["tb1p-new"],
        activityId: "activity-1",
        defaultAddress: "tb1p-new",
        defaultPublicKeyHex: null,
      },
    });
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/email-wallets",
      headers: { "idempotency-key": "idem-resume" },
      payload: {
        externalUserId: "ext-1",
        userEmail: "new@example.com",
        confirmationId: "11111111-1111-4111-8111-000000000001",
      },
    });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(mocks.turnkey.createSubOrganizationWithEmailWallet).not.toHaveBeenCalled();
    expect(mocks.turnkey.getWalletAccountsForOrganization).toHaveBeenCalled();
    expect(res.json().defaultPublicKeyHex).toBe("02" + "aa".repeat(32));
  });
});

describe("/turnkey/email-wallets is closed unless EMAIL_WALLET_CREATE_ENABLED", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is off when the env leaves it unset", () => {
    const env = getEnv({
      TURNKEY_ORGANIZATION_ID: "root-org",
      TURNKEY_API_PUBLIC_KEY: "pub",
      TURNKEY_API_PRIVATE_KEY: "priv",
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
    } as NodeJS.ProcessEnv);
    expect(env.EMAIL_WALLET_CREATE_ENABLED).toBe(false);
  });

  it("refuses an enabled create that has no confirmation proof", async () => {
    const app = await buildServer({ emailWalletCreateEnabled: true });
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/email-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload: { externalUserId: "ext-1", userEmail: "someone-else@example.com" },
    });
    await app.close();
    expect(res.statusCode).toBe(400);
    expect(mocks.turnkey.createSubOrganizationWithEmailWallet).not.toHaveBeenCalled();
  });

  it("answers 410 and creates nothing for any email", async () => {
    const app = await buildServer({ emailWalletCreateEnabled: false });
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/email-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload: { externalUserId: "ext-1", userEmail: "someone-else@example.com" },
    });
    await app.close();
    expect(res.statusCode).toBe(410);
    expect(mocks.turnkey.createSubOrganizationWithEmailWallet).not.toHaveBeenCalled();
    expect(mocks.setPendingRecoveryEmail).not.toHaveBeenCalled();
  });

  it("leaves passkey wallet creation open", async () => {
    const app = await buildServer({ emailWalletCreateEnabled: false });
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/passkey-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload: routes[1].payload,
    });
    await app.close();
    expect(res.statusCode).toBe(200);
  });
});
