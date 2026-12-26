import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keystore } from "../../crypto/keystore";
import { DEFAULT_STATE, type StoredState, type WalletAccount } from "../types";
import { provideVault } from "../vault-client";
import { migrateState } from "../wallet-migrations";
import { walletStore } from "../wallet-store";
import { walletVault } from "../wallet-vault";
import { stubExtensionStorage, stubWebLocks, walletAccount, walletState } from "./extension-realms";

provideVault(walletVault);

const MAINNET_ADDRESS = "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr";
const TESTNET_ADDRESS = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";

const withoutNetwork = (overrides: Partial<StoredState> = {}) => {
  const { network: _network, ...stored } = walletState(overrides);
  return stored;
};
const turnkeyAccount = (btcAddress: string): WalletAccount => ({
  ...walletAccount("t"),
  kind: "turnkey",
  authMethod: "email",
  externalProvider: undefined,
  btcAddress,
});

describe("migrating stored state", () => {
  it.each(["testnet4", "mainnet"] as const)("leaves an existing wallet on %s", (network) => {
    expect(migrateState(walletState({ network })).state.network).toBe(network);
  });

  it.each([
    ["is initialized", withoutNetwork({ accounts: [], activeAccountId: null })],
    ["only has accounts", withoutNetwork({ initialized: false })],
  ])("keeps a wallet with no stored network on testnet4 when it %s", (_name, stored) => {
    const first = migrateState(stored);
    expect(first.state.network).toBe("testnet4");
    expect(first.migrated).toBe(true);
    const second = migrateState(structuredClone(first.state));
    expect(second.state.network).toBe("testnet4");
    expect(second.migrated).toBe(false);
  });

  it("starts a state that never held a wallet on mainnet", () => {
    const stored = withoutNetwork({ initialized: false, accounts: [], activeAccountId: null });
    expect(migrateState(stored).state.network).toBe("mainnet");
  });
});

describe("the wallet store", () => {
  let sealed: StoredState | undefined;

  beforeEach(() => {
    sealed = undefined;
    stubExtensionStorage();
    stubWebLocks();
    vi.spyOn(keystore, "seal").mockImplementation(async (_password, state) => {
      sealed = state as StoredState;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports mainnet before a wallet exists", async () => {
    expect(await walletStore.getState()).toMatchObject({ initialized: false, network: "mainnet" });
    expect(DEFAULT_STATE.network).toBe("mainnet");
  });

  it.each([
    ["a new wallet on mainnet", MAINNET_ADDRESS, "mainnet"],
    ["a wallet whose address the Hub didn't return on mainnet", "", "mainnet"],
    ["a recovered testnet wallet on testnet4", TESTNET_ADDRESS, "testnet4"],
  ])("starts %s", async (_name, btcAddress, network) => {
    await walletStore.completeOnboarding("password", turnkeyAccount(btcAddress));
    expect(sealed?.network).toBe(network);
  });

  it("uses the network onboarding asks for", async () => {
    await walletStore.completeOnboarding("password", turnkeyAccount(MAINNET_ADDRESS), "testnet4");
    expect(sealed?.network).toBe("testnet4");
  });

  it("secures an old unencrypted wallet with no stored network on testnet4", async () => {
    await walletStore.sealLegacyState("password", withoutNetwork());
    expect(sealed?.network).toBe("testnet4");
  });
});
