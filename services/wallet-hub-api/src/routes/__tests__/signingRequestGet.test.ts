import sensible from "@fastify/sensible";
import Fastify from "fastify";
import bs58 from "bs58";
import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  getSigningRequestForApp: vi.fn(),
  markSigningRequestSucceeded: vi.fn(),
  markSigningRequestFailed: vi.fn(),
}));

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) => cb({}),
}));
vi.mock("../../db/signingRequests.js", async (orig) => ({
  ...(await orig<typeof import("../../db/signingRequests.js")>()),
  ...db,
}));

import { hubErrorHandler } from "../../plugins/errorHandler.js";
import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerSigningRequestRoutes } from "../signingRequests.js";

const ID = "11111111-1111-4111-8111-111111111111";

async function buildServer() {
  const app = Fastify();
  // No ARCH_RPC_NODE_URL and no Indexer configured.
  app.decorate("config", { SESSION_ENFORCED_ROUTES: "", BTC_MIN_CONFIRMATIONS: 1 } as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: "app", apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  app.setErrorHandler(hubErrorHandler);
  await app.register(registerSessionAuth);
  await app.register(registerSigningRequestRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

afterEach(() => vi.clearAllMocks());

describe("signing request :id", () => {
  it.each([
    ["GET", `/v1/signing-requests/not-a-uuid`],
    ["POST", `/v1/signing-requests/not-a-uuid/submit`],
  ] as const)("400s a malformed id on %s %s before the DB sees it", async (method, url) => {
    const app = await buildServer();
    const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/id/);
    expect(db.getSigningRequestForApp).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("GET /signing-requests/:id readiness without an Indexer", () => {
  it("answers 200 with the readiness it could work out, not a 501 sent first", async () => {
    const now = new Date().toISOString();
    db.getSigningRequestForApp.mockResolvedValue({
      id: ID,
      app_id: "app",
      user_id: "user",
      status: "pending",
      action_type: "arch.transfer",
      payload_to_sign: {},
      display_json: { from: { archAccountAddress: bs58.encode(Buffer.alloc(32, 1)) } },
      display_hash: "h",
      result_json: null,
      error_json: null,
      expires_at: null,
      created_at: now,
      updated_at: now,
    });
    const app = await buildServer();
    const warn = vi.spyOn(app.log, "warn");

    const res = await app.inject({ method: "GET", url: `/v1/signing-requests/${ID}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ signingRequestId: ID, readiness: { status: "unknown", reason: "ArchRpcNotConfigured" } });
    // Fastify warns "Reply was already sent" when a handler answers twice.
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/already sent/i);
    await app.close();
  });
});
