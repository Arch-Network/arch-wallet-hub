import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * An Arch transaction signature is BIP-322 over the 64 ASCII hex chars of the
 * transaction hash, by the same key arch.sign_message signs with. A message
 * that looks like a transaction hash must be refused, or a dapp could get a
 * transaction signed through the plain "Sign message" prompt.
 */

const getOrCreateUserByExternalId = vi.hoisted(() => vi.fn(async () => ({ id: "user-1" })));
const insertSigningRequest = vi.hoisted(() =>
  vi.fn(async (_client: unknown, input: any) => ({
    id: "11111111-1111-4111-8111-111111111111",
    status: "pending",
    action_type: input.actionType,
  })),
);

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({}),
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  getOrCreateUserByExternalId,
}));
vi.mock("../../db/signingRequests.js", async (orig) => ({
  ...(await orig<typeof import("../../db/signingRequests.js")>()),
  insertSigningRequest,
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => undefined }));

import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerSigningRequestRoutes } from "../signingRequests.js";

// Testnet p2tr address whose output key is the secp256k1 generator's x.
const taprootAddress = "tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq47zagq";

async function buildServer() {
  const app = Fastify();
  app.decorate("config", { SESSION_ENFORCED_ROUTES: "" } as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: "app", apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  await app.register(registerSessionAuth);
  await app.register(registerSigningRequestRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

async function signMessage(messageHex: string) {
  const app = await buildServer();
  try {
    return await app.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        externalUserId: "u",
        signer: { kind: "external", taprootAddress },
        action: { type: "arch.sign_message", messageHex },
      },
    });
  } finally {
    await app.close();
  }
}

const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");
// Shape of SanitizedMessageUtil.hash: lowercase hex of a 32-byte digest.
const TX_HASH = createHash("sha256").update("serialized arch message").digest("hex");

afterEach(() => {
  getOrCreateUserByExternalId.mockClear();
  insertSigningRequest.mockClear();
});

describe("POST /signing-requests arch.sign_message transaction-hash guard", () => {
  it.each([
    ["64 lowercase hex chars as ASCII", hex(TX_HASH)],
    ["64 uppercase hex chars as ASCII", hex(TX_HASH.toUpperCase())],
    ["0x-prefixed hex as ASCII", hex(`0x${TX_HASH}`)],
    ["32 raw bytes", TX_HASH],
  ])("400s %s before touching the DB", async (_label, messageHex) => {
    const res = await signMessage(messageHex);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/transaction hash/);
    expect(getOrCreateUserByExternalId).not.toHaveBeenCalled();
    expect(insertSigningRequest).not.toHaveBeenCalled();
  });

  it("still signs ordinary text", async () => {
    const res = await signMessage(hex("Hello, Arch!"));
    expect(res.statusCode).toBe(200);
    expect(res.json().display.message).toEqual({ hex: hex("Hello, Arch!"), utf8: "Hello, Arch!", byteLength: 12 });
  });

  it("still signs 63 and 65 hex chars", async () => {
    expect((await signMessage(hex(TX_HASH.slice(0, 63)))).statusCode).toBe(200);
    expect((await signMessage(hex(`${TX_HASH}a`))).statusCode).toBe(200);
  });

  it("stores messages with control characters as non-text instead of 500ing", async () => {
    const res = await signMessage(hex("nul\u0000byte"));
    expect(res.statusCode).toBe(200);
    expect(res.json().display.message.utf8).toBeNull();
    expect(insertSigningRequest.mock.calls[0]![1].display.message.utf8).toBeNull();
  });
});
