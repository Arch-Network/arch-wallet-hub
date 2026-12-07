import { describe, it, expect, vi } from "vitest";
import { WalletBootstrap } from "../bootstrap-wallet";
import type { WalletAccount } from "../../state/types";

function makeWalletAuthAccount(overrides: Partial<WalletAccount> = {}): WalletAccount {
  return {
    id: "res-1",
    label: "MetaMask Auth Wallet",
    btcAddress: "tb1pexample",
    publicKeyHex: "aa".repeat(32),
    kind: "turnkey",
    turnkeyResourceId: "res-1",
    organizationId: "suborg-wallet-1",
    authMethod: "wallet",
    authWalletChain: "ethereum",
    authWalletAddress: "0x1234567890abcdef1234567890abcdef12345678", // gitleaks:allow
    authWalletPublicKey: "02" + "11".repeat(32),
    createdAt: 0,
    ...overrides,
  };
}

describe("WalletBootstrap", () => {
  it("stamps ACTIVITY_TYPE_STAMP_LOGIN with the external wallet and submits to Turnkey", async () => {
    const signPayload = vi.fn().mockResolvedValue("ff".repeat(65));
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ activity: { id: "act-1" } }), { status: 200 }),
    );

    const bootstrap = new WalletBootstrap({ signPayload, fetchImpl });
    const account = makeWalletAuthAccount();

    await bootstrap.register({
      account,
      publicKeyHex: "03" + "22".repeat(32),
      expirationSeconds: 3600,
    });

    expect(signPayload).toHaveBeenCalledTimes(1);
    const [chain, address, payload] = signPayload.mock.calls[0];
    expect(chain).toBe("ethereum");
    expect(address).toBe(account.authWalletAddress);
    const parsedBody = JSON.parse(payload);
    expect(parsedBody.type).toBe("ACTIVITY_TYPE_STAMP_LOGIN");
    expect(parsedBody.organizationId).toBe("suborg-wallet-1");
    expect(parsedBody.parameters).toEqual({
      publicKey: "03" + "22".repeat(32),
      expirationSeconds: "3600",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toContain("/public/v1/submit/stamp_login");
    expect(init.method).toBe("POST");
    expect(init.headers["X-Stamp"]).toBeTruthy();
  });

  it("throws when external wallet auth metadata is missing", async () => {
    const bootstrap = new WalletBootstrap();
    const account = makeWalletAuthAccount({ authWalletChain: undefined });
    await expect(
      bootstrap.register({
        account,
        publicKeyHex: "03" + "22".repeat(32),
        expirationSeconds: 3600,
      }),
    ).rejects.toThrow("missing external wallet auth metadata");
  });

  it("throws when Turnkey rejects stamp_login", async () => {
    const signPayload = vi.fn().mockResolvedValue("ee".repeat(64));
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("invalid stamp", { status: 401 }),
    );

    const bootstrap = new WalletBootstrap({ signPayload, fetchImpl });
    const account = makeWalletAuthAccount({
      authWalletChain: "solana",
      authWalletAddress: "So11111111111111111111111111111111111111112",
      authWalletPublicKey: "cc".repeat(32),
    });

    await expect(
      bootstrap.register({
        account,
        publicKeyHex: "03" + "22".repeat(32),
        expirationSeconds: 3600,
      }),
    ).rejects.toThrow("Turnkey wallet stamp_login failed (401)");
  });
});
