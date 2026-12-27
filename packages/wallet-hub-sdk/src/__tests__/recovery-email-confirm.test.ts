import { describe, expect, it } from "vitest";
import { WalletHubClient } from "../client.js";

describe("recovery email confirmation client", () => {
  it("reads status and posts the encrypted confirmation code", async () => {
    const calls: Array<{ path: string; method: string; body: unknown }> = [];
    const fetchImpl = (async (urlStr: string, init: RequestInit = {}) => {
      const url = new URL(urlStr);
      calls.push({
        path: url.pathname.replace(/^\/v1/, ""),
        method: init.method ?? "GET",
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.pathname.endsWith("/status")) {
        return new Response(JSON.stringify({
          recoveryEmailMasked: "a***a@example.com",
          pendingEmailMasked: null,
          verified: false,
          needsConfirmation: true,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.pathname.endsWith("/confirm/start")) {
        return new Response(JSON.stringify({
          challengeId: "chal-1",
          otpEncryptionTargetBundle: "target",
          emailMasked: "a***a@example.com",
          expiresAt: "2026-12-23T00:00:00.000Z",
          alreadyVerified: false,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        verified: true,
        recoveryEmailMasked: "a***a@example.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const client = new WalletHubClient({
      baseUrl: "http://localhost:3001",
      network: "testnet",
      fetchImpl,
      sessionToken: "whs_v1_test",
    });
    await client.getRecoveryEmailStatus();
    await client.startRecoveryEmailConfirm({ email: "ada@example.com" });
    await client.verifyRecoveryEmailConfirm({ challengeId: "chal-1", encryptedOtpBundle: "bundle" });
    await client.completeRecoveryEmailConfirm({ challengeId: "chal-1" });
    await client.cancelRecoveryEmailConfirm();
    expect(calls.map((c) => c.path)).toEqual([
      "/recovery/email/status",
      "/recovery/email/confirm/start",
      "/recovery/email/confirm/verify",
      "/recovery/email/confirm/complete",
      "/recovery/email/confirm/cancel",
    ]);
  });
});
