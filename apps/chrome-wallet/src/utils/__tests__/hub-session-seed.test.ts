import { beforeEach, describe, expect, it, vi } from "vitest";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { WalletHubClient, WalletHubError } from "@arch-network/wallet-hub-sdk";
import { keystore } from "../../crypto/keystore";
import { deriveLocalTaprootAccounts } from "../../crypto/local-seed";
import { legacyLocalKeyFrom } from "../../state/local-account-keys";
import { DEFAULT_STATE, type WalletAccount } from "../../state/types";
import { walletStore } from "../../state/wallet-store";
import { provideVault } from "../../state/vault-client";
import { walletVault } from "../../state/wallet-vault";
import { extractSchnorrHexFromWalletSignature } from "../bip322-witness";
import { computeBip322ToSignTaprootSighash, hexToBytes } from "../bip322";
import { ensureHubSession } from "../hub-session";
import { hubSignerForAccount } from "../hub-signer";
import { getClient, invalidateClientCache } from "../sdk";
import { ensureSwapSigningSession } from "../swap-onboarding";

provideVault(walletVault);

const tokens = vi.hoisted(() => new Map<string, string>());

vi.mock("../hub-session-store", () => ({
  readHubToken: vi.fn(async (user: string, account: string) => tokens.get(`${user}|${account}`) ?? null),
  writeHubToken: vi.fn(async (user: string, account: string, token: string) => {
    tokens.set(`${user}|${account}`, token);
  }),
}));
vi.mock("../log", () => ({ log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

const hub = WalletHubClient.prototype;
const client = {
  setSessionToken: vi.spyOn(hub, "setSessionToken"),
  createExternalSessionChallenge: vi.spyOn(hub, "createExternalSessionChallenge"),
  mintExternalSessionToken: vi.spyOn(hub, "mintExternalSessionToken"),
  createWalletLinkChallenge: vi.spyOn(hub, "createWalletLinkChallenge"),
  verifyWalletLinkChallenge: vi.spyOn(hub, "verifyWalletLinkChallenge"),
};

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const KEYS = deriveLocalTaprootAccounts(MNEMONIC);
const seed: WalletAccount = {
  id: "local-1",
  label: "Seed Wallet",
  ...KEYS.mainnet,
  localKeys: KEYS,
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 1,
};

function signatureIsValid(address: string, message: string, witness: string): boolean {
  return ecc.verifySchnorr(
    computeBip322ToSignTaprootSighash({ signerAddress: address, message }),
    bitcoin.address.fromBech32(address).data,
    hexToBytes(extractSchnorrHexFromWalletSignature(witness)),
  );
}

const NOT_LINKED = new WalletHubError(
  "WalletHub error 400 Bad Request: InvalidResource: No linked wallet found for this user with the given provider and address. Link the wallet first.",
  400,
  undefined,
);

beforeEach(() => {
  vi.clearAllMocks();
  tokens.clear();
  vi.spyOn(walletStore, "getInstallId").mockResolvedValue("install-1");
  const state = {
    ...DEFAULT_STATE,
    hubApiKey: "key",
    accounts: [seed],
    activeAccountId: seed.id,
  };
  vi.spyOn(keystore, "read").mockImplementation(async () =>
    structuredClone({ ...state, localSeeds: { [seed.id]: MNEMONIC } }),
  );
  vi.spyOn(walletStore, "getState").mockResolvedValue(state);
  vi.spyOn(walletStore, "requireUnlockedState").mockResolvedValue(state);
  client.createExternalSessionChallenge.mockImplementation(async ({ address }) => ({
    challengeId: "session-1",
    message: `Wallet Hub session challenge\nAddress: ${address}`,
    expiresAt: "",
  }));
  client.createWalletLinkChallenge.mockImplementation(async ({ address }) => ({
    challengeId: "link-1",
    message: `Prove ownership:\n${address}`,
    expiresAt: "",
  }));
  client.verifyWalletLinkChallenge.mockResolvedValue({} as never);
  client.mintExternalSessionToken.mockResolvedValue({
    sessionToken: "token-1",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
});

describe("ensureHubSession (seed wallet)", () => {
  it("links the key on first use, then signs in, with signatures from the wallet's own key", async () => {
    client.createExternalSessionChallenge.mockRejectedValueOnce(NOT_LINKED);
    const { btcAddress, publicKeyHex } = KEYS.mainnet;

    await expect(ensureHubSession(seed, "mainnet")).resolves.toBe("ok");

    const externalUserId = `install-1:${btcAddress}`;
    expect(client.createWalletLinkChallenge).toHaveBeenCalledWith({
      externalUserId,
      walletProvider: "arch-seed",
      address: btcAddress,
      publicKeyHex,
    });
    const link = client.verifyWalletLinkChallenge.mock.calls[0]![0];
    expect(link).toMatchObject({ externalUserId, challengeId: "link-1" });
    expect(signatureIsValid(btcAddress, `Prove ownership:\n${btcAddress}`, link.signature)).toBe(true);

    const mint = client.mintExternalSessionToken.mock.calls[0]![0];
    expect(mint.challengeId).toBe("session-1");
    expect(
      signatureIsValid(btcAddress, `Wallet Hub session challenge\nAddress: ${btcAddress}`, mint.signature),
    ).toBe(true);
    expect(client.setSessionToken).toHaveBeenLastCalledWith("token-1");
  });

  it("doesn't link again once linked, and reuses a cached token", async () => {
    await ensureHubSession(seed, "mainnet");
    await ensureHubSession(seed, "mainnet");
    expect(client.createWalletLinkChallenge).not.toHaveBeenCalled();
    expect(client.mintExternalSessionToken).toHaveBeenCalledTimes(1);

    // Any later client for this wallet carries the token.
    client.setSessionToken.mockClear();
    invalidateClientCache();
    await getClient();
    expect(client.setSessionToken).toHaveBeenCalledWith("token-1");
  });

  it("signs in separately per address, so a token never covers another key", async () => {
    await ensureHubSession(seed, "mainnet");
    await ensureHubSession({ ...seed, ...KEYS.testnet4 }, "testnet4");
    await ensureHubSession({ ...seed, ...legacyLocalKeyFrom(KEYS, "testnet4") }, "mainnet");
    const users = client.createExternalSessionChallenge.mock.calls.map(([body]) => body.externalUserId);
    expect(new Set(users).size).toBe(3);
  });

  it("doesn't link on any other failure", async () => {
    client.createExternalSessionChallenge.mockRejectedValue(new WalletHubError("WalletHub error 503", 503, undefined));
    await expect(ensureHubSession(seed, "mainnet")).resolves.toBe("failed");
    expect(client.createWalletLinkChallenge).not.toHaveBeenCalled();
  });

  it("refuses to sign a 'challenge' that is really a transaction hash", async () => {
    client.createExternalSessionChallenge.mockResolvedValue({ challengeId: "x", message: "ab".repeat(32), expiresAt: "" });
    await expect(ensureHubSession(seed, "mainnet")).resolves.toBe("failed");
    expect(client.mintExternalSessionToken).not.toHaveBeenCalled();
  });
});

describe("hubSignerForAccount", () => {
  it("names a seed wallet by its key, never by an empty resource id", () => {
    expect(hubSignerForAccount(seed)).toEqual({
      kind: "external",
      taprootAddress: KEYS.mainnet.btcAddress,
      publicKeyHex: KEYS.mainnet.publicKeyHex,
    });
  });

  it("keeps resource ids for Turnkey wallets", () => {
    expect(hubSignerForAccount({ ...seed, kind: "turnkey", authMethod: "passkey", turnkeyResourceId: "res-1" })).toEqual({
      kind: "turnkey",
      resourceId: "res-1",
    });
  });
});

describe("ensureSwapSigningSession", () => {
  it("lets a seed wallet through: it signs with its own key", async () => {
    await expect(ensureSwapSigningSession(seed)).resolves.toBeUndefined();
  });
});
