import { describe, expect, it } from "vitest";
import { WalletHubClient, WalletHubError } from "../client.js";

function clientAnswering(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = new WalletHubClient({
    baseUrl: "http://localhost:3001",
    network: "mainnet",
    fetchImpl: (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
  });
  return { client, calls };
}

const REQUEST = { provider: "google" as const, oidcToken: "header.payload.signature", publicKey: `02${"ab".repeat(32)}` };

describe("social sign-in client", () => {
  it("posts the token and key, on the wallet's network, without another user's session", async () => {
    const { client, calls } = clientAnswering(200, { created: true, resourceId: "resource-1" });
    client.setSessionToken("whs_v1_someone_else");

    expect((await client.signInWithOAuth(REQUEST)).resourceId).toBe("resource-1");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://localhost:3001/v1/auth/oauth");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(REQUEST);
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("x-network")).toBe("mainnet");
    expect(headers.get("authorization")).toBeNull();
  });

  it("keeps the Hub's code on a 409", async () => {
    const { client } = clientAnswering(409, { code: "identity_exists", message: "taken", emailMasked: "a***@example.com" });
    const err = await client.signInWithOAuth(REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletHubError);
    expect(err).toMatchObject({ status: 409, code: "identity_exists" });
  });
});
