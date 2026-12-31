import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APP = "7b0e0a52-6f0f-4c43-9c1e-0f6f7c1d2e3a";
const apps = new Map<string, { id: string; name: string; disabled_at: string | null }>();
const keys: Array<{ appId: string; name: string; keyHash: string; keyPrefix: string }> = [];

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({ withDbTransaction: (_db: unknown, run: (client: unknown) => unknown) => run({}) }));
vi.mock("../../db/apps.js", () => ({
  createApp: vi.fn(),
  getAppById: async (_client: unknown, { id }: { id: string }) => apps.get(id) ?? null,
  insertAppApiKey: async (_client: unknown, key: (typeof keys)[number]) => {
    keys.push(key);
    return { id: `key-${keys.length}` };
  },
}));

const { registerPlatformRoutes } = await import("../platform.js");

async function issue(appId: string, admin = "admin-secret", body: unknown = { name: "mobile" }) {
  const app = Fastify();
  app.decorate("config", { PLATFORM_ADMIN_API_KEY: "admin-secret", NODE_ENV: "test" } as never);
  await app.register(sensible);
  await app.register(registerPlatformRoutes, { prefix: "/v1" });
  return app.inject({ method: "POST", url: `/v1/platform/apps/${appId}/api-keys`, headers: { "x-admin-api-key": admin }, payload: body as object });
}

beforeEach(() => {
  keys.length = 0;
  apps.clear();
  apps.set(APP, { id: APP, name: "Arch Wallet", disabled_at: null });
});

describe("POST /v1/platform/apps/:appId/api-keys", () => {
  it("adds a key to the app it names, and stores only its hash", async () => {
    const answer = await issue(APP);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ appId: APP, name: "Arch Wallet", apiKeyId: "key-1" });
    const { apiKey } = answer.json();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ appId: APP, name: "mobile" });
    expect(JSON.stringify(keys)).not.toContain(apiKey);
  });

  it("gives a different key each time", async () => {
    expect((await issue(APP)).json().apiKey).not.toBe((await issue(APP)).json().apiKey);
  });

  it("refuses anyone without the admin key", async () => {
    expect((await issue(APP, "wrong")).statusCode).toBe(401);
    expect(keys).toEqual([]);
  });

  it("issues nothing for an app that is unknown, disabled or not an id", async () => {
    expect((await issue("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
    apps.get(APP)!.disabled_at = "2026-01-01";
    expect((await issue(APP)).statusCode).toBe(404);
    expect((await issue("nope")).statusCode).toBe(400);
    expect((await issue(APP, "admin-secret", {})).statusCode).toBe(400);
    expect(keys).toEqual([]);
  });
});
