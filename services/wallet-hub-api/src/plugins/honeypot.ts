import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import { logSecurityEvent, pathOf, SECURITY_EVENT } from "../security/events.js";

/**
 * Decoy paths scanners hit. Production ALB sends only `/v1/*` to this
 * API, so the `/v1/...` twins catch the same probes on hub.arch.network.
 * Each answers a normal 404 and writes HoneypotHit.
 */
export const HONEYPOT_PATHS = [
  "/admin",
  "/.env",
  "/.git/config",
  "/v1/debug",
  "/wp-login.php",
  "/actuator",
  "/v1/admin",
  "/v1/.env",
  "/v1/.git/config",
  "/v1/wp-login.php",
  "/v1/actuator",
] as const;

const HONEYPOT_SET = new Set<string>(HONEYPOT_PATHS);

export function normalizePath(url: string): string {
  const path = pathOf(url);
  if (path.length > 1 && path.endsWith("/")) return path.slice(0, -1);
  return path;
}

export function isHoneypotPath(url: string): boolean {
  const path = normalizePath(url);
  if (HONEYPOT_SET.has(path)) return true;
  for (const honeypot of HONEYPOT_PATHS) {
    if (path.startsWith(`${honeypot}/`)) return true;
  }
  return false;
}

const honeypotPlugin: FastifyPluginAsync = async (server) => {
  server.addHook("onRequest", async (request, reply) => {
    if (request.method === "OPTIONS") return;
    if (!isHoneypotPath(request.url)) return;
    logSecurityEvent(request, SECURITY_EVENT.honeypotHit);
    return reply.code(404).send({
      statusCode: 404,
      error: "Not Found",
      message: "Not Found",
    });
  });
};

export const registerHoneypot = fp(honeypotPlugin, { name: "honeypot" });
