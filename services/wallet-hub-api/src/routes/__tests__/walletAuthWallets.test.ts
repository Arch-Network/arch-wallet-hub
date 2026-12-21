import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { ed25519 } from "@noble/curves/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex } from "@noble/hashes/utils";
import bs58 from "bs58";

import { WALLET_AUTH_CONNECT_MESSAGES } from "../../turnkey/walletAuthProof.js";

/**
 * POST /v1/turnkey/wallet-wallets:
 *   - creating without a possession proof, or with a bad one, is 401 and
 *     never calls Turnkey;
 *   - a valid Ethereum or Solana proof creates;
 *   - resolving an existing wallet-auth row stays proof-free for
 *     pre-0.10.4 clients;
 *   - a unique-index race (23505) returns the winning row.
 */

const ETH_MESSAGE = WALLET_AUTH_CONNECT_MESSAGES.ethereum[0]!;
const SOL_MESSAGE = WALLET_AUTH_CONNECT_MESSAGES.solana[0]!;
const USER_ID = "user-1";

function personalSignDigest(message: string): Uint8Array {
  const msg = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msg.length}`);
  const combined = new Uint8Array(prefix.length + msg.length);
  combined.set(prefix, 0);
  combined.set(msg, prefix.length);
  return keccak_256(combined);
}

function ethWallet() {
  const priv = secp256k1.utils.randomPrivateKey();
  const compressed = bytesToHex(secp256k1.getPublicKey(priv, true));
  const uncompressed = secp256k1.getPublicKey(priv, false);
  const address = `0x${bytesToHex(keccak_256(uncompressed.subarray(1)).subarray(12))}`;
  const sign = (message: string) => {
    const sig = secp256k1.sign(personalSignDigest(message), priv);
    const v = (27 + sig.recovery).toString(16).padStart(2, "0");
    return `0x${sig.toCompactHex()}${v}`;
  };
  return { publicKey: compressed, address, sign };
}

function solWallet() {
  const priv = ed25519.utils.randomPrivateKey();
  const pub = ed25519.getPublicKey(priv);
  const sign = (message: string) => bytesToHex(ed25519.sign(new TextEncoder().encode(message), priv));
  return { publicKey: bytesToHex(pub), address: bs58.encode(pub), sign };
}

const mocks = vi.hoisted(() => {
  const existing: { user: { id: string } | null; resources: any[]; byAddress: any | null } = {
    user: null,
    resources: [],
    byAddress: null,
  };
  return {
    existing,
    reset: () => {
      existing.user = null;
      existing.resources = [];
      existing.byAddress = null;
    },
    insertTurnkeyResource: vi.fn(async (_c: unknown, p: any) => ({
      id: "resource-new",
      user_id: p.userId,
      organization_id: p.organizationId,
      wallet_id: p.walletId,
      default_address: p.defaultAddress,
      default_public_key_hex: p.defaultPublicKeyHex,
      auth_method: p.authMethod,
      wallet_chain: p.walletChain,
      wallet_address: p.walletAddress,
    })),
    findWalletAuthResourceByAddress: vi.fn(async () => existing.byAddress),
    listTurnkeyResourcesForUserForApp: vi.fn(async () => existing.resources),
    getUserByExternalId: vi.fn(async () => existing.user),
    getOrCreateUserByExternalId: vi.fn(async () => ({ id: USER_ID })),
    userHasCredentials: vi.fn(async () => false),
    markIdempotencySucceeded: vi.fn(async () => undefined),
    markIdempotencyFailed: vi.fn(async () => undefined),
    turnkey: {
      createSubOrganizationWithWalletApiKey: vi.fn(async () => ({
        subOrganizationId: "sub-org-new",
        rootUserId: "root-user-new",
        walletId: "wallet-new",
        addresses: ["tb1p-new"],
        activityId: "activity-new",
      })),
      getWalletAccountsForOrganization: vi.fn(async () => ({
        accounts: [{ address: "tb1p-new", publicKey: "02" + "aa".repeat(32) }],
      })),
    },
  };
});

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({}),
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));
vi.mock("../../turnkey/store.js", () => ({ getTurnkeyClient: () => mocks.turnkey }));
vi.mock("../../idempotency/idempotency.js", async (orig) => ({
  ...(await orig<typeof import("../../idempotency/idempotency.js")>()),
  consumeIdempotencyKey: async () => ({ kind: "created", row: { id: "idem-1" } }),
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  userHasCredentials: mocks.userHasCredentials,
  getUserByExternalId: mocks.getUserByExternalId,
  getOrCreateUserByExternalId: mocks.getOrCreateUserByExternalId,
}));
vi.mock("../../db/queries.js", async (orig) => ({
  ...(await orig<typeof import("../../db/queries.js")>()),
  insertTurnkeyResource: mocks.insertTurnkeyResource,
  findWalletAuthResourceByAddress: mocks.findWalletAuthResourceByAddress,
  listTurnkeyResourcesForUserForApp: mocks.listTurnkeyResourcesForUserForApp,
  markIdempotencySucceeded: mocks.markIdempotencySucceeded,
  markIdempotencyFailed: mocks.markIdempotencyFailed,
}));

import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerTurnkeyRoutes } from "../turnkey.js";

async function buildApp() {
  const app = Fastify();
  app.decorate("config", {
    TURNKEY_ORGANIZATION_ID: "root-org",
    SESSION_ENFORCED_ROUTES: "",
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

function ethCreateBody(wallet: ReturnType<typeof ethWallet>, extra: Record<string, unknown> = {}) {
  return {
    externalUserId: "ext-1",
    publicKey: wallet.publicKey,
    curveType: "API_KEY_CURVE_SECP256K1",
    walletChain: "ethereum",
    walletAddress: wallet.address,
    ...extra,
  };
}

function solCreateBody(wallet: ReturnType<typeof solWallet>, extra: Record<string, unknown> = {}) {
  return {
    externalUserId: "ext-1",
    publicKey: wallet.publicKey,
    curveType: "API_KEY_CURVE_ED25519",
    walletChain: "solana",
    walletAddress: wallet.address,
    ...extra,
  };
}

async function post(payload: Record<string, unknown>) {
  const app = await buildApp();
  const res = await app.inject({
    method: "POST",
    url: "/v1/turnkey/wallet-wallets",
    headers: { "idempotency-key": "idem-key" },
    payload,
  });
  await app.close();
  return res;
}

describe("POST /v1/turnkey/wallet-wallets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
    mocks.findWalletAuthResourceByAddress.mockImplementation(async () => mocks.existing.byAddress);
    mocks.listTurnkeyResourcesForUserForApp.mockImplementation(async () => mocks.existing.resources);
    mocks.getUserByExternalId.mockImplementation(async () => mocks.existing.user);
    mocks.userHasCredentials.mockResolvedValue(false);
  });

  it("401s a create with no connectMessage or signature and does not call Turnkey", async () => {
    const wallet = ethWallet();
    const res = await post(ethCreateBody(wallet));
    expect(res.statusCode).toBe(401);
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).not.toHaveBeenCalled();
    expect(mocks.insertTurnkeyResource).not.toHaveBeenCalled();
  });

  it("401s a create with an invalid possession proof and does not call Turnkey", async () => {
    const victim = ethWallet();
    const attacker = ethWallet();
    const res = await post(
      ethCreateBody(victim, {
        connectMessage: ETH_MESSAGE,
        signature: attacker.sign(ETH_MESSAGE),
      }),
    );
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toMatch(/wallet signature rejected/);
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).not.toHaveBeenCalled();
    expect(mocks.insertTurnkeyResource).not.toHaveBeenCalled();
  });

  it("401s a create whose proof address does not match and does not call Turnkey", async () => {
    const wallet = ethWallet();
    const other = ethWallet();
    const res = await post(
      ethCreateBody(wallet, {
        walletAddress: other.address,
        connectMessage: ETH_MESSAGE,
        signature: wallet.sign(ETH_MESSAGE),
      }),
    );
    expect(res.statusCode).toBe(401);
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).not.toHaveBeenCalled();
  });

  it("creates a wallet-auth sub-org for a valid Ethereum possession proof", async () => {
    const wallet = ethWallet();
    const res = await post(
      ethCreateBody(wallet, {
        connectMessage: ETH_MESSAGE,
        signature: wallet.sign(ETH_MESSAGE),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resourceId: "resource-new",
      organizationId: "sub-org-new",
      walletId: "wallet-new",
    });
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).toHaveBeenCalledTimes(1);
    expect(mocks.insertTurnkeyResource).toHaveBeenCalledTimes(1);
  });

  it("creates a wallet-auth sub-org for a valid Solana possession proof", async () => {
    const wallet = solWallet();
    const res = await post(
      solCreateBody(wallet, {
        connectMessage: SOL_MESSAGE,
        signature: wallet.sign(SOL_MESSAGE),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resourceId: "resource-new",
      organizationId: "sub-org-new",
    });
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).toHaveBeenCalledTimes(1);
  });

  it("resolves an existing wallet-auth row without connectMessage or signature", async () => {
    const wallet = ethWallet();
    mocks.existing.user = { id: USER_ID };
    mocks.existing.resources = [
      {
        id: "resource-existing",
        user_id: USER_ID,
        organization_id: "sub-org-existing",
        wallet_id: "wallet-existing",
        default_address: "tb1p-existing",
        default_public_key_hex: "02" + "bb".repeat(32),
        auth_method: "wallet",
        wallet_chain: "ethereum",
        wallet_address: wallet.address,
      },
    ];
    const res = await post(ethCreateBody(wallet));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resourceId: "resource-existing",
      organizationId: "sub-org-existing",
      walletId: "wallet-existing",
      activityId: "",
    });
    expect(mocks.turnkey.createSubOrganizationWithWalletApiKey).not.toHaveBeenCalled();
    expect(mocks.insertTurnkeyResource).not.toHaveBeenCalled();
  });

  it("returns the winning row when a concurrent create hits the unique index", async () => {
    const wallet = ethWallet();
    mocks.insertTurnkeyResource.mockRejectedValueOnce(
      Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" }),
    );
    mocks.findWalletAuthResourceByAddress
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "resource-winner",
        user_id: USER_ID,
        organization_id: "sub-org-winner",
        wallet_id: "wallet-winner",
        default_address: "tb1p-winner",
        default_public_key_hex: "02" + "cc".repeat(32),
        auth_method: "wallet",
        wallet_chain: "ethereum",
        wallet_address: wallet.address,
      });
    const res = await post(
      ethCreateBody(wallet, {
        connectMessage: ETH_MESSAGE,
        signature: wallet.sign(ETH_MESSAGE),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resourceId: "resource-winner",
      organizationId: "sub-org-winner",
      walletId: "wallet-winner",
    });
    expect(mocks.markIdempotencySucceeded).toHaveBeenCalled();
    expect(mocks.markIdempotencyFailed).not.toHaveBeenCalled();
  });
});
