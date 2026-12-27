import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import { logSecurityEvent, SECURITY_EVENT } from "../security/events.js";
import { findProbePatterns } from "../security/probePatterns.js";

const SKIP_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-api-key",
  "x-admin-api-key",
  "turnkey-api-private-key",
  "turnkey-api-public-key",
  "x-turnkey-api-private-key",
  "x-turnkey-api-public-key",
]);

function headerValues(headers: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const [name, raw] of Object.entries(headers)) {
    if (SKIP_HEADERS.has(name.toLowerCase())) continue;
    if (typeof raw === "string") values.push(raw);
    else if (Array.isArray(raw)) {
      for (const entry of raw) if (typeof entry === "string") values.push(entry);
    }
  }
  return values;
}

/** Scan path, query, and non-secret headers. Bodies are left alone (PSBTs, hex). */
export function probePatternsInRequest(url: string, headers: Record<string, unknown>): string[] {
  const found = new Set<string>();
  for (const pattern of findProbePatterns(url)) found.add(pattern);
  for (const value of headerValues(headers)) {
    for (const pattern of findProbePatterns(value)) found.add(pattern);
  }
  return [...found];
}

const probeDetectPlugin: FastifyPluginAsync = async (server) => {
  server.addHook("onRequest", async (request) => {
    const patterns = probePatternsInRequest(request.url, request.headers as Record<string, unknown>);
    if (patterns.length === 0) return;
    logSecurityEvent(request, SECURITY_EVENT.probePayload, { patterns, source: "request" });
  });
};

export const registerProbeDetect = fp(probeDetectPlugin, { name: "probe-detect" });
