import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { genRequestId, registerObservability } from "../observability.js";

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: (_db: unknown, run: (client: unknown) => unknown) => run({}),
}));
vi.mock("../../db/apps.js", () => ({
  getAppApiKeyByHash: async (_client: unknown, { keyHash }: { keyHash: string }) => {
    if (keyHash === "revoked-hash") {
      return {
        id: "key-revoked",
        app_id: "app-1",
        key_prefix: "abcd1234",
        revoked_at: "2026-01-01",
        app_disabled_at: null,
      };
    }
    return null;
  },
  touchAppApiKeyLastUsed: async () => undefined,
}));
vi.mock("../../platform/apiKeys.js", () => ({
  sha256Hex: (input: string) => (input === "revoked-key" ? "revoked-hash" : "other-hash"),
}));

const { registerAppAuth } = await import("../appAuth.js");

describe("API key misuse", () => {
  it("logs ApiKeyMisuse for an invalid key and a revoked key, without the secret", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = Fastify({
      logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
      requestIdHeader: false,
      genReqId: genRequestId,
    });
    await app.register(sensible);
    await app.register(registerObservability);
    await app.register(registerAppAuth);
    app.get("/v1/wallets", async () => ({ ok: true }));
    await app.ready();

    const invalid = await app.inject({
      method: "GET",
      url: "/v1/wallets",
      remoteAddress: "203.0.113.8",
      headers: { "x-api-key": "guessed-key", "user-agent": "probe" },
    });
    const revoked = await app.inject({
      method: "GET",
      url: "/v1/wallets",
      remoteAddress: "203.0.113.8",
      headers: { "x-api-key": "revoked-key", "user-agent": "probe" },
    });
    expect(invalid.statusCode).toBe(401);
    expect(revoked.statusCode).toBe(401);

    const misuse = logged.filter((line) => line.msg === "ApiKeyMisuse");
    expect(misuse).toEqual([
      expect.objectContaining({ reason: "invalid", remoteAddress: "203.0.113.8", userAgent: "probe" }),
      expect.objectContaining({ reason: "revoked", apiKeyPrefix: "abcd1234", apiKeyId: "key-revoked" }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("guessed-key");
    expect(JSON.stringify(logged)).not.toContain("revoked-key");
    await app.close();
  });
});
