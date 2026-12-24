import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Create routes must check the confirmation proof before they consume an
 * idempotency key or insert a user. A Turnkey failure must leave the proof
 * reusable, and a retry must resume the same sub-org.
 */

const USER_ID = "user-1";
const PROOF = "11111111-1111-4111-8111-000000000001";

const mocks = vi.hoisted(() => ({
  usersCreated: 0,
  idempotencyConsumed: 0,
  proofStatus: "proved" as "proved" | "reserved" | "consumed",
  createdWallet: null as null | Record<string, unknown>,
  findCreateProof: vi.fn(async () => (mocks.proofStatus === "consumed" ? null : { id: PROOF, created_wallet: mocks.createdWallet })),
  reserveCreateProof: vi.fn(async () => {
    if (mocks.proofStatus === "consumed") return null;
    if (mocks.proofStatus === "reserved" && !mocks.createdWallet) return null;
    mocks.proofStatus = "reserved";
    return { id: PROOF, created_wallet: mocks.createdWallet };
  }),
  recordReservedCreateWallet: vi.fn(async (_c: unknown, p: { wallet: Record<string, unknown> }) => {
    mocks.createdWallet = p.wallet;
  }),
  consumeReservedCreateProof: vi.fn(async () => {
    if (mocks.proofStatus !== "reserved") return null;
    mocks.proofStatus = "consumed";
    return { id: PROOF };
  }),
  releaseCreateProof: vi.fn(async () => {
    if (mocks.proofStatus === "reserved" && !mocks.createdWallet) mocks.proofStatus = "proved";
  }),
  consumeCreateProof: vi.fn(async () => {
    if (mocks.proofStatus !== "proved") return null;
    mocks.proofStatus = "consumed";
    return { id: PROOF };
  }),
  getOrCreateUserByExternalId: vi.fn(async () => {
    mocks.usersCreated += 1;
    return { id: USER_ID };
  }),
  consumeIdempotencyKey: vi.fn(async () => {
    mocks.idempotencyConsumed += 1;
    return { kind: "created", row: { id: "idem-1" } };
  }),
  turnkey: {
    createSubOrganizationWithWallet: vi.fn(async () => ({
      subOrganizationId: "sub-org-1",
      rootUserId: "root-user-1",
      walletId: "wallet-1",
      addresses: ["tb1p-new"],
      activityId: "activity-1",
    })),
    getWalletAccountsForOrganization: vi.fn(async () => ({
      accounts: [{ address: "tb1p-new", publicKey: "02" + "aa".repeat(32) }],
    })),
  },
}));

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({}),
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../idempotency/idempotency.js", async (orig) => ({
  ...(await orig<typeof import("../../idempotency/idempotency.js")>()),
  consumeIdempotencyKey: mocks.consumeIdempotencyKey,
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  userHasCredentials: async () => false,
  getOrCreateUserByExternalId: mocks.getOrCreateUserByExternalId,
}));
vi.mock("../../db/recoveryEmail.js", () => ({
  setPendingRecoveryEmail: async () => undefined,
  activateConfirmedRecoveryEmail: async () => true,
  findCreateProof: mocks.findCreateProof,
  reserveCreateProof: mocks.reserveCreateProof,
  recordReservedCreateWallet: mocks.recordReservedCreateWallet,
  consumeReservedCreateProof: mocks.consumeReservedCreateProof,
  releaseCreateProof: mocks.releaseCreateProof,
  consumeCreateProof: mocks.consumeCreateProof,
}));
vi.mock("../../db/recovery.js", async (orig) => ({
  ...(await orig<typeof import("../../db/recovery.js")>()),
  hashEmailForRateLimit: (email: string) => email.trim().toLowerCase(),
}));
vi.mock("../../db/queries.js", async (orig) => ({
  ...(await orig<typeof import("../../db/queries.js")>()),
  insertTurnkeyResource: async (_c: unknown, p: unknown) => ({ id: "resource-1", ...(p as object) }),
  markIdempotencySucceeded: async () => undefined,
  markIdempotencyFailed: async () => undefined,
}));

import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerTurnkeyRoutes } from "../turnkey.js";

async function buildServer() {
  const app = Fastify();
  app.decorate("config", {
    TURNKEY_ORGANIZATION_ID: "root-org",
    SESSION_ENFORCED_ROUTES: "",
    EMAIL_WALLET_CREATE_ENABLED: false,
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

const payload = {
  externalUserId: "ext-1",
  userEmail: "ada@example.com",
  confirmationId: PROOF,
  passkey: { challenge: "Y2hhbGxlbmdl", attestation: {} },
};

describe("passkey create confirmation guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.usersCreated = 0;
    mocks.idempotencyConsumed = 0;
    mocks.proofStatus = "proved";
    mocks.createdWallet = null;
    mocks.findCreateProof.mockImplementation(async () =>
      mocks.proofStatus === "consumed" ? null : { id: PROOF, created_wallet: mocks.createdWallet },
    );
  });

  it("rejects a bad proof before it consumes the idempotency key or creates a user", async () => {
    mocks.findCreateProof.mockResolvedValueOnce(null);
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/passkey-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload,
    });
    await app.close();
    expect(res.statusCode).toBe(400);
    expect(mocks.idempotencyConsumed).toBe(0);
    expect(mocks.usersCreated).toBe(0);
    expect(mocks.turnkey.createSubOrganizationWithWallet).not.toHaveBeenCalled();
  });

  it("does not consume the proof when Turnkey rejects the create", async () => {
    mocks.turnkey.createSubOrganizationWithWallet.mockRejectedValueOnce(
      Object.assign(new Error("rejected"), { code: 3 }),
    );
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/passkey-wallets",
      headers: { "idempotency-key": "idem-key" },
      payload,
    });
    await app.close();
    expect(res.statusCode).toBe(400);
    expect(mocks.consumeReservedCreateProof).not.toHaveBeenCalled();
    expect(mocks.releaseCreateProof).toHaveBeenCalled();
    expect(mocks.proofStatus).toBe("proved");
  });

  it("resumes the same sub-org when a reserved proof already recorded the wallet", async () => {
    mocks.proofStatus = "reserved";
    mocks.createdWallet = {
      subOrganizationId: "sub-org-1",
      rootUserId: "root-user-1",
      walletId: "wallet-1",
      addresses: ["tb1p-new"],
      activityId: "activity-1",
      defaultAddress: "tb1p-new",
      defaultPublicKeyHex: "02" + "aa".repeat(32),
    };
    const app = await buildServer();
    const res = await app.inject({
      method: "POST",
      url: "/v1/turnkey/passkey-wallets",
      headers: { "idempotency-key": "idem-retry" },
      payload,
    });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(mocks.turnkey.createSubOrganizationWithWallet).not.toHaveBeenCalled();
    expect(res.json().organizationId).toBe("sub-org-1");
  });
});
