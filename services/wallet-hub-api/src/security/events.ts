import type { FastifyRequest } from "fastify";

/** CloudWatch metric filters in infra/cdk/lib/api-error-alarms.ts match these `msg` values. */
export const SECURITY_EVENT = {
  honeypotHit: "HoneypotHit",
  routeScan: "RouteScan",
  probePayload: "ProbePayload",
  apiKeyMisuse: "ApiKeyMisuse",
  platformAppCreated: "PlatformAppCreated",
  platformAdminDenied: "PlatformAdminDenied",
} as const;

export type SecurityEventName = (typeof SECURITY_EVENT)[keyof typeof SECURITY_EVENT];

const USER_AGENT_MAX = 180;
const PATH_MAX = 200;
const FIELD_MAX = 200;

export function pathOf(url: string): string {
  const path = url.split("?")[0] ?? "";
  return path.slice(0, PATH_MAX);
}

export function clientUserAgent(request: FastifyRequest): string {
  const raw = request.headers["user-agent"];
  return typeof raw === "string" ? raw.slice(0, USER_AGENT_MAX) : "";
}

function clip(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, FIELD_MAX);
  if (Array.isArray(value)) return value.slice(0, 12).map((entry) => clip(entry));
  return value;
}

/**
 * One structured security line. Fields are attacker-controlled (path,
 * user agent, app name), so they are clipped; secrets never belong here.
 */
export function logSecurityEvent(
  request: FastifyRequest,
  msg: SecurityEventName,
  fields: Record<string, unknown> = {},
): void {
  const clipped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    clipped[key] = clip(value);
  }
  request.log.warn(
    {
      reqId: request.id,
      remoteAddress: request.ip,
      userAgent: clientUserAgent(request),
      method: request.method,
      path: pathOf(request.url),
      ...clipped,
    },
    msg,
  );
}
