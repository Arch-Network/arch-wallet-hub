import { describe, expect, it } from "vitest";
import { WalletHubClient } from "../client.js";

const BASE = "http://localhost:3001";

function clientFor(routes: Record<string, unknown>) {
  const calls: Array<{ path: string; body: unknown }> = [];
  const fetchImpl = (async (urlStr: string, init: RequestInit = {}) => {
    const url = new URL(urlStr);
    const path = url.pathname.replace(/^\/v1/, "");
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    const body = routes[path];
    if (!body) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { client: new WalletHubClient({ baseUrl: BASE, fetchImpl }), calls };
}

describe("encrypted recovery email client", () => {
  it("posts the encrypted bundle and the signed login, never a plaintext code", async () => {
    const { client, calls } = clientFor({
      "/recovery/email/v2/start": {
        emailMasked: "a***@example.com",
        expiresAt: "2026-12-03T00:00:00.000Z",
        otpEncryptionTargetBundle: "target-bundle",
      },
      "/recovery/email/v2/verify": {
        verificationToken: "jwt",
        organizationId: "sub-org",
        rootUserId: "root",
        walletId: "wallet",
        resourceId: "resource",
        defaultAddress: null,
        defaultPublicKeyHex: null,
        externalUserId: null,
        authMethod: "email",
      },
      "/recovery/email/v2/session": {
        session: "session-jwt",
        expiresInSeconds: 3600,
        organizationId: "sub-org",
        rootUserId: "root",
        walletId: "wallet",
        resourceId: "resource",
        defaultAddress: null,
        defaultPublicKeyHex: null,
        externalUserId: null,
        authMethod: "email",
      },
    });

    const started = await client.startRecoveryEmailOtpV2({
      challengeId: "chal",
      candidateToken: "tok",
      email: "ada@example.com",
    });
    const verified = await client.verifyRecoveryEmailV2({
      challengeId: "chal",
      candidateToken: "tok",
      encryptedOtpBundle: "enc-bundle",
    });
    const session = await client.openRecoveryEmailSessionV2({
      challengeId: "chal",
      candidateToken: "tok",
      verificationToken: verified.verificationToken,
      publicKey: "02aa",
      clientSignature: {
        scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
        publicKey: "02aa",
        message: "{}",
        signature: "ab",
      },
    });

    expect(started.otpEncryptionTargetBundle).toBe("target-bundle");
    expect(session.session).toBe("session-jwt");
    expect(session).not.toHaveProperty("credentialBundle");
    expect(verified).not.toHaveProperty("credentialBundle");
    const wire = JSON.stringify(calls);
    expect(wire).not.toContain("000000");
    expect(wire).not.toContain("otpCode");
    expect(calls.map((c) => c.path)).toEqual([
      "/recovery/email/v2/start",
      "/recovery/email/v2/verify",
      "/recovery/email/v2/session",
    ]);
    expect(calls[1]?.body).toEqual({
      challengeId: "chal",
      candidateToken: "tok",
      encryptedOtpBundle: "enc-bundle",
    });
  });
});
