import { describe, it, expect, vi } from "vitest";
import { TurnkeyService } from "../client.js";

function makeServiceWithMockClient(createSubOrgImpl: ReturnType<typeof vi.fn>) {
  const svc = Object.create(TurnkeyService.prototype) as TurnkeyService;
  (svc as any).organizationId = "parent-org-1";
  (svc as any).client = {
    createSubOrganization: createSubOrgImpl,
  };
  (svc as any).pollActivity = vi.fn().mockImplementation(async (_id: string, _org: unknown, initial: unknown) => initial);
  return svc;
}

describe("TurnkeyService.createSubOrganizationWithWalletApiKey", () => {
  it("creates a V8 sub-org with secp256k1 API key and no authenticators or email for Ethereum", async () => {
    const createSubOrganization = vi.fn().mockResolvedValue({
      activity: {
        id: "act-eth-1",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: {
          createSubOrganizationResultV8: {
            subOrganizationId: "suborg-eth-1",
            rootUserIds: ["root-eth-1"],
            wallet: {
              walletId: "wallet-eth-1",
              addresses: ["tb1pethwalletaddr"],
            },
          },
        },
      },
    });

    const svc = makeServiceWithMockClient(createSubOrganization);
    const res = await svc.createSubOrganizationWithWalletApiKey({
      subOrganizationName: "arch-app-user-wallet",
      rootUser: {
        userName: "ext-user-1",
        apiKeyName: "ethereum-wallet-auth",
        publicKey: "02" + "ab".repeat(32),
        curveType: "API_KEY_CURVE_SECP256K1",
      },
      wallet: {
        walletName: "My ETH-Auth Wallet",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR",
        path: "m/86'/1'/0'/0/0",
      },
    });

    expect(res).toEqual({
      subOrganizationId: "suborg-eth-1",
      rootUserId: "root-eth-1",
      walletId: "wallet-eth-1",
      addresses: ["tb1pethwalletaddr"],
      activityId: "act-eth-1",
    });

    expect(createSubOrganization).toHaveBeenCalledTimes(1);
    const callArg = createSubOrganization.mock.calls[0][0];
    expect(callArg.type).toBe("ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8");
    expect(callArg.organizationId).toBe("parent-org-1");
    expect(callArg.parameters.rootUsers).toEqual([
      {
        userName: "ext-user-1",
        apiKeys: [
          {
            apiKeyName: "ethereum-wallet-auth",
            publicKey: "02" + "ab".repeat(32),
            curveType: "API_KEY_CURVE_SECP256K1",
          },
        ],
        authenticators: [],
        oauthProviders: [],
      },
    ]);
    expect(callArg.parameters.rootUsers[0].userEmail).toBeUndefined();
  });

  it("creates a V8 sub-org with ed25519 API key for Solana", async () => {
    const createSubOrganization = vi.fn().mockResolvedValue({
      activity: {
        id: "act-sol-1",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: {
          createSubOrganizationResultV8: {
            subOrganizationId: "suborg-sol-1",
            rootUserIds: ["root-sol-1"],
            wallet: {
              walletId: "wallet-sol-1",
              addresses: ["bc1psolwalletaddr"],
            },
          },
        },
      },
    });

    const svc = makeServiceWithMockClient(createSubOrganization);
    const res = await svc.createSubOrganizationWithWalletApiKey({
      subOrganizationName: "arch-app-user-sol",
      rootUser: {
        userName: "ext-user-2",
        apiKeyName: "solana-wallet-auth",
        publicKey: "cd".repeat(32),
        curveType: "API_KEY_CURVE_ED25519",
      },
      wallet: {
        walletName: "My SOL-Auth Wallet",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR",
        path: "m/86'/0'/0'/0/0",
      },
    });

    expect(res.subOrganizationId).toBe("suborg-sol-1");
    expect(res.walletId).toBe("wallet-sol-1");
    const callArg = createSubOrganization.mock.calls[0][0];
    expect(callArg.type).toBe("ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8");
    expect(callArg.parameters.rootUsers).toEqual([
      {
        userName: "ext-user-2",
        apiKeys: [
          {
            apiKeyName: "solana-wallet-auth",
            publicKey: "cd".repeat(32),
            curveType: "API_KEY_CURVE_ED25519",
          },
        ],
        authenticators: [],
        oauthProviders: [],
      },
    ]);
    expect(res.rootUserId).toBe("root-sol-1");
    expect(res.addresses).toEqual(["bc1psolwalletaddr"]);
  });

  it("throws if the Turnkey activity does not complete", async () => {
    const createSubOrganization = vi.fn().mockResolvedValue({
      activity: {
        id: "act-fail-1",
        status: "ACTIVITY_STATUS_FAILED",
        result: {},
      },
    });

    const svc = makeServiceWithMockClient(createSubOrganization);
    await expect(
      svc.createSubOrganizationWithWalletApiKey({
        subOrganizationName: "arch-app-fail",
        rootUser: {
          userName: "ext-user-fail",
          apiKeyName: "ethereum-wallet-auth",
          publicKey: "02" + "aa".repeat(32),
          curveType: "API_KEY_CURVE_SECP256K1",
        },
        wallet: {
          walletName: "Fail Wallet",
          addressFormat: "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR",
          path: "m/86'/1'/0'/0/0",
        },
      }),
    ).rejects.toThrow("Turnkey createSubOrganization (wallet) did not complete");
  });
});
