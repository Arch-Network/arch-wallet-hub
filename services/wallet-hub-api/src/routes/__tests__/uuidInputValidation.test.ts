import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { registerRecoveryRoutes } from "../recovery.js";
import { registerTurnkeySessionRoutes } from "../turnkeySessions.js";
import { registerWalletLinkingRoutes } from "../walletLinking.js";

/**
 * Non-UUID ids used to reach Postgres uuid columns and come back as
 * HTTP 500 / 22P02:
 *
 *   POST /v1/recovery/email/start        { challengeId: "nonexistent-chal" }
 *   POST /v1/recovery/email/verify       { challengeId: "chal_empty_…" }
 *   POST /v1/wallet-links/verify         { challengeId: "nonexistent-chal" }
 *
 * The same hole existed on /recovery/email/v2/* and
 * POST /turnkey/indexeddb-keys. Schema validation now 400s those values
 * before the handler (and the DB) run. Legacy recovery still accepts an
 * app-store review id (`chal_review_` + 32 hex chars), which never hits
 * the uuid column.
 */
const UUID = "11111111-1111-4111-8111-111111111111";
const REVIEW_ID = `chal_review_${"ab".repeat(16)}`;

async function buildApp() {
  const app = Fastify();
  app.decorate("config", { SESSION_ENFORCED_ROUTES: "" } as never);
  await app.register(sensible);
  await app.register(registerSessionAuth);
  await app.register(registerRecoveryRoutes, { prefix: "/v1" });
  await app.register(registerWalletLinkingRoutes, { prefix: "/v1" });
  await app.register(registerTurnkeySessionRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

const CLIENT_SIGNATURE = {
  scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
  publicKey: "02" + "ab".repeat(32),
  message: "m",
  signature: "ab".repeat(32),
};

describe("UUID input validation (22P02 500 regression)", () => {
  it.each([
    ["POST", "/v1/recovery/email/start", { challengeId: "nonexistent-chal", candidateToken: "t", email: "a@b.co" }],
    ["POST", "/v1/recovery/email/start", { challengeId: "chal_empty_not_a_review_id", candidateToken: "t", email: "a@b.co" }],
    [
      "POST",
      "/v1/recovery/email/verify",
      { challengeId: "nonexistent-chal", candidateToken: "t", code: "000000", ephemeralPublicKey: "04aa" },
    ],
    [
      "POST",
      "/v1/recovery/email/verify",
      { challengeId: "chal_empty_not_a_review_id", candidateToken: "t", code: "000000", ephemeralPublicKey: "04aa" },
    ],
    ["POST", "/v1/recovery/email/v2/start", { challengeId: "nonexistent-chal", candidateToken: "t", email: "a@b.co" }],
    [
      "POST",
      "/v1/recovery/email/v2/verify",
      { challengeId: "chal_empty_x", candidateToken: "t", encryptedOtpBundle: "bundle" },
    ],
    [
      "POST",
      "/v1/recovery/email/v2/session",
      {
        challengeId: "nonexistent-chal",
        candidateToken: "t",
        verificationToken: "v",
        publicKey: "02" + "ab".repeat(32),
        clientSignature: CLIENT_SIGNATURE,
      },
    ],
    [
      "POST",
      "/v1/wallet-links/verify",
      { externalUserId: "user-1", challengeId: "nonexistent-chal", signature: "sig" },
    ],
    [
      "POST",
      "/v1/turnkey/indexeddb-keys",
      { externalUserId: "user-1", resourceId: "not-a-uuid", publicKey: "02" + "ab".repeat(32) },
    ],
  ] as const)("400s a non-UUID id on %s %s", async (method, url, payload) => {
    const app = await buildApp();
    const res = await app.inject({ method, url, payload });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("22P02");
    expect(res.body).not.toContain("invalid input syntax");
    const field = url.includes("indexeddb") ? "resourceId" : "challengeId";
    expect(res.body).toContain(field);
    await app.close();
  });

  it("lets a UUID and a review challenge id pass legacy recovery validation", async () => {
    const app = await buildApp();
    for (const challengeId of [UUID, REVIEW_ID]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/recovery/email/start",
        payload: { challengeId, candidateToken: "t", email: "a@b.co" },
      });
      // No app context: the handler runs and stops before the DB.
      expect(res.statusCode, challengeId).toBe(401);
      expect(res.body).not.toContain("22P02");
    }
    const v2 = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/start",
      payload: { challengeId: UUID, candidateToken: "t", email: "a@b.co" },
    });
    expect(v2.statusCode).toBe(401);
    await app.close();
  });

  it("rejects a review challenge id on the v2 recovery routes", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/recovery/email/v2/start",
      payload: { challengeId: REVIEW_ID, candidateToken: "t", email: "a@b.co" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("challengeId");
    await app.close();
  });

  it("lets a UUID pass wallet-link and indexeddb validation", async () => {
    const app = await buildApp();
    const link = await app.inject({
      method: "POST",
      url: "/v1/wallet-links/verify",
      payload: { externalUserId: "user-1", challengeId: UUID, signature: "sig" },
    });
    // No app context, so the credential check and the handler stop before the DB.
    expect(link.statusCode).toBe(401);

    const key = await app.inject({
      method: "POST",
      url: "/v1/turnkey/indexeddb-keys",
      payload: { externalUserId: "user-1", resourceId: UUID, publicKey: "02" + "ab".repeat(32) },
    });
    expect(key.statusCode).toBe(401);
    expect(key.body).not.toContain("22P02");
    await app.close();
  });
});
