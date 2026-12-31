import type { FastifyPluginAsync } from "fastify";
import { Type } from "@sinclair/typebox";
import crypto from "node:crypto";
import { getDbPool } from "../db/pool.js";
import { withDbTransaction } from "../db/tx.js";
import { createApp, getAppById, insertAppApiKey } from "../db/apps.js";
import { generateApiKey } from "../platform/apiKeys.js";
import { logSecurityEvent, SECURITY_EVENT } from "../security/events.js";
import { firstProbePattern } from "../security/probePatterns.js";

const APP_NAME_MAX = 128;
const PLACEHOLDER_ADMIN_KEY = "CHANGE_ME";

/**
 * Constant-time string comparison. `crypto.timingSafeEqual` requires
 * equal-length inputs, so we normalize lengths and *always* run the
 * comparison (over the longer length) to keep timing independent of
 * the provided key's length. Returns false when either input is empty.
 */
function timingSafeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  const aBuf = Buffer.alloc(len);
  const bBuf = Buffer.alloc(len);
  aBuf.write(a);
  bBuf.write(b);
  const eq = crypto.timingSafeEqual(aBuf, bBuf);
  return eq && a.length === b.length;
}

function requireAdmin(server: any, request: any, reply: any) {
  const expected = server.config.PLATFORM_ADMIN_API_KEY as string | undefined;
  const production = server.config.NODE_ENV === "production";
  if (!expected || (production && expected === PLACEHOLDER_ADMIN_KEY)) {
    // Hard-fail in production: an un-configured admin key effectively
    // disables app/key creation, which is OK, but we want to surface
    // it as a misconfiguration rather than a 501 that ops might miss.
    if (production) {
      request.log.error("PLATFORM_ADMIN_API_KEY is required in production");
      return reply.serviceUnavailable("Admin API disabled");
    }
    return reply.notImplemented("PLATFORM_ADMIN_API_KEY not configured");
  }

  const auth = request.headers["authorization"];
  const x = request.headers["x-admin-api-key"];
  const provided =
    (typeof x === "string" && x.trim()) ||
    (typeof auth === "string" && auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()) ||
    "";

  if (!timingSafeEqualStrings(provided, expected)) {
    logSecurityEvent(request, SECURITY_EVENT.platformAdminDenied, {
      reason: provided ? "invalid" : "missing",
    });
    return reply.unauthorized("Invalid admin API key");
  }
}

const CreateAppBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: APP_NAME_MAX }),
  initialKeyName: Type.Optional(Type.String({ minLength: 1, maxLength: APP_NAME_MAX }))
});

const CreateAppResponse = Type.Object({
  appId: Type.String(),
  name: Type.String(),
  apiKeyId: Type.String(),
  apiKey: Type.String()
});

const CreateApiKeyParams = Type.Object({ appId: Type.String({ format: "uuid" }) });
const CreateApiKeyBody = Type.Object({ name: Type.String({ minLength: 1 }) });

export const registerPlatformRoutes: FastifyPluginAsync = async (server) => {
  server.post(
    "/platform/apps",
    {
      schema: {
        summary: "Create an app and issue an initial API key (admin only)",
        tags: ["platform"],
        body: CreateAppBody,
        response: { 200: CreateAppResponse }
      }
    },
    async (request, reply) => {
      const denied = requireAdmin(server, request, reply);
      if (denied) return denied;

      const db = getDbPool();
      const body = request.body as any;
      const keyName = body.initialKeyName ?? "default";
      const probe = firstProbePattern(body.name) ?? firstProbePattern(keyName);
      if (probe) {
        logSecurityEvent(request, SECURITY_EVENT.probePayload, {
          patterns: [probe],
          source: "app_name",
          appName: body.name,
        });
        return reply.badRequest("Invalid app name");
      }

      const created = await withDbTransaction(db, async (client) => {
        const app = await createApp(client, { name: body.name });
        const gen = generateApiKey();
        const apiKeyRow = await insertAppApiKey(client, {
          appId: app.id,
          name: keyName,
          keyHash: gen.keyHash,
          keyPrefix: gen.keyPrefix
        });
        return { app, apiKeyRow, plaintext: gen.apiKey };
      });

      logSecurityEvent(request, SECURITY_EVENT.platformAppCreated, {
        appName: created.app.name,
        appId: created.app.id,
        apiKeyId: created.apiKeyRow.id,
      });

      return {
        appId: created.app.id,
        name: created.app.name,
        apiKeyId: created.apiKeyRow.id,
        apiKey: created.plaintext
      };
    }
  );

  // Every wallet belongs to the app whose key made it. Clients that must
  // open each other's wallets (the extension, Arch Prime, the mobile app)
  // share one app and have a key each, so one can be revoked alone.
  server.post(
    "/platform/apps/:appId/api-keys",
    {
      schema: {
        summary: "Issue another API key for an existing app (admin only)",
        tags: ["platform"],
        params: CreateApiKeyParams,
        body: CreateApiKeyBody,
        response: { 200: CreateAppResponse }
      }
    },
    async (request, reply) => {
      const denied = requireAdmin(server, request, reply);
      if (denied) return denied;

      const { appId } = request.params as { appId: string };
      const { name } = request.body as { name: string };
      const gen = generateApiKey();

      const issued = await withDbTransaction(getDbPool(), async (client) => {
        const app = await getAppById(client, { id: appId });
        if (!app || app.disabled_at) return null;
        const row = await insertAppApiKey(client, {
          appId: app.id,
          name,
          keyHash: gen.keyHash,
          keyPrefix: gen.keyPrefix
        });
        return { app, row };
      });
      if (!issued) return reply.notFound("Unknown or disabled app");

      request.log.info({ appId, apiKeyId: issued.row.id, apiKeyPrefix: gen.keyPrefix }, "platform.api_key.issued");
      return { appId: issued.app.id, name: issued.app.name, apiKeyId: issued.row.id, apiKey: gen.apiKey };
    }
  );
};
