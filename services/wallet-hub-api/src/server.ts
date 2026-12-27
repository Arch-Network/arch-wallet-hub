import Fastify from "fastify";
import proxyAddr from "@fastify/proxy-addr";
import sensible from "@fastify/sensible";
import { getEnv } from "./config/env.js";
import { registerDb } from "./plugins/db.js";
import { genRequestId, registerObservability } from "./plugins/observability.js";
import { registerOpenApi } from "./plugins/openapi.js";
import { hubErrorHandler } from "./plugins/errorHandler.js";
import { registerTurnkey } from "./plugins/turnkey.js";
import { registerIndexer } from "./plugins/indexer.js";
import { registerAppAuth } from "./plugins/appAuth.js";
import { registerHoneypot } from "./plugins/honeypot.js";
import { registerProbeDetect } from "./plugins/probeDetect.js";
import { registerSessionAuth } from "./plugins/sessionAuth.js";
import { registerCors } from "./plugins/cors.js";
import { registerSecurityHeaders } from "./plugins/securityHeaders.js";
import { registerRequireHttps } from "./plugins/requireHttps.js";
import { registerRateLimit } from "./plugins/rateLimit.js";
import { registerAuthSessionRoutes } from "./routes/authSessions.js";
import { registerAuthOAuthRoutes, registerJwksRoute } from "./routes/authOAuth.js";
import { createIdTokenSigner } from "./auth/idToken.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerPlatformRoutes } from "./routes/platform.js";
import { registerTurnkeyRoutes } from "./routes/turnkey.js";
import { registerTurnkeySessionRoutes } from "./routes/turnkeySessions.js";
import { registerWalletLinkingRoutes } from "./routes/walletLinking.js";
import { registerArchAccountRoutes } from "./routes/archAccounts.js";
import { registerSigningRequestRoutes } from "./routes/signingRequests.js";
import { registerBtcTransactionRoutes } from "./routes/btcTransactions.js";
import { registerRecoveryRoutes } from "./routes/recovery.js";
import { registerExtensionRoutes } from "./routes/extension.js";
import { registerErrorReportRoutes } from "./routes/errorReports.js";
import { registerIndexerRoutes } from "./routes/indexer.js";
import { configureAudit } from "./audit/audit.js";
import { resolveAuditSecret, DEV_AUDIT_SECRET_SENTINEL } from "./audit/chain.js";

declare module "fastify" {
  interface FastifyInstance {
    config: ReturnType<typeof getEnv>;
  }
}

/**
 * Exactly one proxy sits in front of the API in every supported deploy:
 * the ALB on ECS (hub.arch.network CNAMEs straight to it, and only the
 * ALB's security group can reach port 3005) or nginx in docker-compose.
 * Trusting more than the nearest hop lets a client pick `request.ip`
 * via X-Forwarded-For. Adding a CDN in front means bumping this.
 */
const isInternalProxy = proxyAddr.compile(["uniquelocal", "loopback"]);
export function trustProxy(address: string, hop: number): boolean {
  return hop === 0 && isInternalProxy(address, hop);
}

/** What the logger strips from every line. Exported so a test can log through it. */
export const LOG_REDACT = {
  paths: [
    "req.headers.authorization",
    "req.headers.cookie",
    "req.headers['x-api-key']",
    "req.headers['x-admin-api-key']",
    "req.headers['turnkey-api-private-key']",
    "req.headers['turnkey-api-public-key']",
    "req.headers['x-turnkey-api-private-key']",
    "req.headers['x-turnkey-api-public-key']"
  ],
  remove: true
};

export async function createServer() {
  const config = getEnv(process.env);

  const server = Fastify({
    logger: { level: config.LOG_LEVEL, redact: LOG_REDACT },
    // The id comes from genRequestId alone: with a header name here
    // Fastify would take the caller's x-request-id exactly as sent.
    requestIdHeader: false,
    genReqId: genRequestId,
    // `request.ip` must reflect the real client for per-IP rate
    // limiting and audit-log correctness.
    trustProxy,
    // Hard cap on request body size. Largest legitimate payload is a
    // signed PSBT or Arch transaction (well under 256 KiB); the
    // default 1 MiB leaves room for JSON parse DoS.
    bodyLimit: 256 * 1024
  });

  server.decorate("config", config);
  server.log.info(
    { ARCH_TRANSFER_REQUIRE_ANCHORED_UTXO: (config as any).ARCH_TRANSFER_REQUIRE_ANCHORED_UTXO },
    "arch.transfer policy"
  );

  // Initialize the audit-chain HMAC secret BEFORE any plugin or
  // route that could touch audit_logs. resolveAuditSecret throws in
  // production if AUDIT_HMAC_SECRET is missing (env.ts also asserts
  // this -- belt-and-suspenders against a misconfigured embedding).
  // In dev/test the sentinel kicks in and we log loudly so the
  // operator notices.
  const auditSecret = resolveAuditSecret(config);
  configureAudit(auditSecret);
  if (auditSecret === DEV_AUDIT_SECRET_SENTINEL) {
    server.log.warn(
      "AUDIT_HMAC_SECRET unset — using dev-only sentinel. Audit chain is NOT tamper-evident.",
    );
  }

  // The Arch ID token's signing key, once per process (auth/idToken.ts).
  // Production refuses to boot without a configured key (env.ts); dev and
  // test get an ephemeral one, loudly.
  const idTokenSigner = createIdTokenSigner({
    issuer: config.ID_TOKEN_ISSUER,
    privateJwkJson: config.ID_TOKEN_PRIVATE_JWK,
    previousJwksJson: config.ID_TOKEN_PREVIOUS_JWKS,
    allowEphemeral: config.NODE_ENV !== "production",
  });
  server.decorate("idTokenSigner", idTokenSigner);
  if (idTokenSigner.ephemeral) {
    server.log.warn(
      "ID_TOKEN_PRIVATE_JWK unset — signing Arch ID tokens with an ephemeral dev key; tokens die with this process.",
    );
  }

  await server.register(sensible);
  // Set on the root before any route plugin registers, so every route
  // inherits it: 5xx answers carry a fixed message and the request id,
  // never the internal error text (plugins/errorHandler.ts).
  server.setErrorHandler(hubErrorHandler);
  // Security headers run before everything so even error responses
  // carry them.
  await server.register(registerSecurityHeaders);
  // Enforce HTTPS (no-op unless REQUIRE_HTTPS=true) right after headers
  // so a plaintext request is rejected before any auth / route logic.
  await server.register(registerRequireHttps);
  // CORS must run before auth so OPTIONS preflights don't get rejected.
  await server.register(registerCors);
  await server.register(registerObservability);
  // Honeypots and probe logging run before app auth so a scanner
  // hitting /.env is a 404 HoneypotHit, not a 401 Missing API key.
  await server.register(registerHoneypot);
  await server.register(registerProbeDetect);
  await server.register(registerDb);
  await server.register(registerTurnkey);
  await server.register(registerIndexer);
  await server.register(registerOpenApi, { basePath: "/v1" });
  await server.register(registerAppAuth);
  // Register the requireSession preHandler factory before any route
  // module that opts into it. The plugin only decorates; no
  // global hook is installed.
  await server.register(registerSessionAuth);
  // Rate limit AFTER appAuth so the keyGenerator can use the
  // authenticated apiKeyId.
  await server.register(registerRateLimit);
  await server.register(registerAuthSessionRoutes, { prefix: "/v1" });
  await server.register(registerAuthOAuthRoutes, { prefix: "/v1" });
  await server.register(registerJwksRoute);
  await server.register(registerHealthRoutes, { prefix: "/v1" });
  await server.register(registerPlatformRoutes, { prefix: "/v1" });
  await server.register(registerTurnkeyRoutes, { prefix: "/v1" });
  await server.register(registerTurnkeySessionRoutes, { prefix: "/v1" });
  await server.register(registerWalletLinkingRoutes, { prefix: "/v1" });
  await server.register(registerArchAccountRoutes, { prefix: "/v1" });
  await server.register(registerSigningRequestRoutes, { prefix: "/v1" });
  await server.register(registerBtcTransactionRoutes, { prefix: "/v1" });
  await server.register(registerRecoveryRoutes, { prefix: "/v1" });
  await server.register(registerExtensionRoutes, { prefix: "/v1" });
  await server.register(registerErrorReportRoutes, { prefix: "/v1" });
  await server.register(registerIndexerRoutes, { prefix: "/v1" });

  return server;
}
