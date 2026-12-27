import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { genRequestId, registerObservability } from "../../plugins/observability.js";

const created: Array<{ name: string }> = [];

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: (_db: unknown, run: (client: unknown) => unknown) => run({}),
}));
vi.mock("../../db/apps.js", () => ({
  createApp: async (_client: unknown, { name }: { name: string }) => {
    created.push({ name });
    return { id: "app-1", name, disabled_at: null, created_at: "2026-01-01" };
  },
  insertAppApiKey: async () => ({ id: "key-1" }),
}));

const { registerPlatformRoutes } = await import("../platform.js");

async function buildApp(opts: { admin?: string; nodeEnv?: string } = {}) {
  const logged: Array<Record<string, unknown>> = [];
  const app = Fastify({
    logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
    requestIdHeader: false,
    genReqId: genRequestId,
  });
  app.decorate("config", {
    PLATFORM_ADMIN_API_KEY: opts.admin,
    NODE_ENV: opts.nodeEnv ?? "test",
  } as never);
  await app.register(sensible);
  await app.register(registerObservability);
  await app.register(registerPlatformRoutes, { prefix: "/v1" });
  await app.ready();
  return { app, logged };
}

beforeEach(() => {
  created.length = 0;
});

describe("POST /v1/platform/apps", () => {
  it("refuses an unauthenticated caller and writes PlatformAdminDenied", async () => {
    const { app, logged } = await buildApp({ admin: "admin-secret" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/platform/apps",
      remoteAddress: "203.0.113.10",
      headers: { "content-type": "application/json", "user-agent": "curl/8.0" },
      payload: { name: "pentest-b96020db" },
    });
    expect(res.statusCode).toBe(401);
    expect(created).toEqual([]);
    expect(logged.find((line) => line.msg === "PlatformAdminDenied")).toMatchObject({
      remoteAddress: "203.0.113.10",
      userAgent: "curl/8.0",
      reason: "missing",
    });
    await app.close();
  });

  it("refuses a wrong admin key", async () => {
    const { app } = await buildApp({ admin: "admin-secret" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/platform/apps",
      headers: { "x-admin-api-key": "wrong", "content-type": "application/json" },
      payload: { name: "legit" },
    });
    expect(res.statusCode).toBe(401);
    expect(created).toEqual([]);
    await app.close();
  });

  it("creates an app for a valid admin key and writes PlatformAppCreated", async () => {
    const { app, logged } = await buildApp({ admin: "admin-secret" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/platform/apps",
      remoteAddress: "198.51.100.4",
      headers: {
        "x-admin-api-key": "admin-secret",
        "content-type": "application/json",
        "user-agent": "wallet-hub-ci",
      },
      payload: { name: "Arch Wallet" },
    });
    expect(res.statusCode).toBe(200);
    expect(created).toEqual([{ name: "Arch Wallet" }]);
    expect(logged.find((line) => line.msg === "PlatformAppCreated")).toMatchObject({
      remoteAddress: "198.51.100.4",
      userAgent: "wallet-hub-ci",
      appName: "Arch Wallet",
      appId: "app-1",
    });
    expect(JSON.stringify(logged)).not.toContain(res.json().apiKey);
    await app.close();
  });

  it("rejects probe app names even with a valid admin key", async () => {
    const { app, logged } = await buildApp({ admin: "admin-secret" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/platform/apps",
      headers: { authorization: "Bearer admin-secret", "content-type": "application/json" },
      payload: { name: "x'; SELECT pg_sleep(3)--" },
    });
    expect(res.statusCode).toBe(400);
    expect(created).toEqual([]);
    expect(logged.find((line) => line.msg === "ProbePayload")).toMatchObject({
      source: "app_name",
      patterns: ["pg_sleep"],
    });
    await app.close();
  });

  it("disables app creation in production when the admin key is the placeholder", async () => {
    const { app } = await buildApp({ admin: "CHANGE_ME", nodeEnv: "production" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/platform/apps",
      headers: { "x-admin-api-key": "CHANGE_ME", "content-type": "application/json" },
      payload: { name: "Arch Wallet" },
    });
    expect(res.statusCode).toBe(503);
    expect(created).toEqual([]);
    await app.close();
  });
});
