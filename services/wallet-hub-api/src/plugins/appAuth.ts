import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import { sha256Hex } from "../platform/apiKeys.js";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import { getAppApiKeyByHash, touchAppApiKeyLastUsed } from "../db/apps.js";
import { isHoneypotPath } from "./honeypot.js";
import { logSecurityEvent, SECURITY_EVENT } from "../security/events.js";

export type AppAuthContext = {
  appId: string;
  apiKeyId: string;
  apiKeyPrefix: string;
};

declare module "fastify" {
  interface FastifyRequest {
    app?: AppAuthContext;
  }
}

function extractApiKey(req: { headers: Record<string, unknown> }): string | null {
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim()) return xApiKey.trim();

  const auth = req.headers["authorization"];
  if (typeof auth === "string") {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

function isPublicPath(url: string): boolean {
  // Allow health + OpenAPI docs without auth.
  if (url === "/v1/health") return true;
  if (url.startsWith("/v1/health/")) return true;
  if (url.startsWith("/v1/docs")) return true;
  if (url.startsWith("/v1/platform")) return true; // bootstrapped via admin key
  if (isHoneypotPath(url)) return true;
  if (url.startsWith("/documentation")) return true; // swagger default
  if (url.startsWith("/v1/documentation")) return true;
  // Static connector page loaded by the Chrome extension as a controlled
  // origin for external-wallet (Xverse/UniSat) injection.
  // Returns inert HTML only -- no DB access, no secrets.
  if (url.startsWith("/v1/extension/connect")) return true;
  // The Arch ID token's public keys: any verifier (rewards, a notifier)
  // reads them, and a JWKS is public by definition.
  if (url === "/.well-known/jwks.json" || url === "/v1/auth/jwks") return true;
  return false;
}

const appAuthPlugin: FastifyPluginAsync = async (server) => {
  server.addHook("onRequest", async (request, reply) => {
    // Allow CORS preflights through without auth.
    if (request.method === "OPTIONS") return;
    if (isPublicPath(request.url)) return;

    const apiKey = extractApiKey({ headers: request.headers as any });
    if (!apiKey) return reply.unauthorized("Missing API key (send X-API-Key or Authorization: Bearer)");

    const db = getDbPool();
    const keyHash = sha256Hex(apiKey);

    const row = await withDbTransaction(db, async (client) => {
      const k = await getAppApiKeyByHash(client, { keyHash });
      if (k) await touchAppApiKeyLastUsed(client, { id: k.id });
      return k;
    });

    if (!row) {
      logSecurityEvent(request, SECURITY_EVENT.apiKeyMisuse, { reason: "invalid" });
      return reply.unauthorized("Invalid API key");
    }
    if (row.revoked_at) {
      logSecurityEvent(request, SECURITY_EVENT.apiKeyMisuse, {
        reason: "revoked",
        apiKeyPrefix: row.key_prefix,
        apiKeyId: row.id,
      });
      return reply.unauthorized("API key revoked");
    }
    // Reject keys belonging to a disabled app even if the key itself
    // was never individually revoked.
    if (row.app_disabled_at) {
      logSecurityEvent(request, SECURITY_EVENT.apiKeyMisuse, {
        reason: "app_disabled",
        apiKeyPrefix: row.key_prefix,
        apiKeyId: row.id,
      });
      return reply.unauthorized("App disabled");
    }

    request.app = { appId: row.app_id, apiKeyId: row.id, apiKeyPrefix: row.key_prefix };
  });
};

// Disable encapsulation so the onRequest hook applies to all routes registered after this plugin.
export const registerAppAuth = fp(appAuthPlugin, { name: "app-auth" });
