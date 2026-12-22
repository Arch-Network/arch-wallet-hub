import { beforeEach, describe, expect, it, vi } from "vitest";
import { keystore } from "../../crypto/keystore";
import { deriveLocalTaprootAccount, deriveLocalTaprootAccounts } from "../../crypto/local-seed";
import { reEncodeTaprootAddress } from "../../utils/addressNetwork";
import { identityAddress, resolveAccountAddresses } from "../account-addresses";
import { legacyLocalKeyFrom, withStandardLocalKey } from "../local-account-keys";
import { CURRENT_SCHEMA_VERSION, DEFAULT_STATE, type StoredState, type NetworkId, type WalletAccount } from "../types";
import { migrateState } from "../wallet-migrations";
import { walletStore } from "../wallet-store";
import { provideVault } from "../vault-client";
import { walletVault } from "../wallet-vault";

provideVault(walletVault);

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const STANDARD_MAINNET = "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr";
const STANDARD_TESTNET = "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj";
const LEGACY_MAINNET = "bc1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqgga2ca";
const KEYS = deriveLocalTaprootAccounts(MNEMONIC);

/** The state 0.10.3 stored for a seed wallet created on `createdOn`. */
function state0103(createdOn: NetworkId, network: NetworkId): StoredState {
  const account: WalletAccount = {
    id: "local-1",
    label: "Seed Wallet",
    ...deriveLocalTaprootAccount(MNEMONIC, createdOn),
    kind: "local",
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "seed",
    createdAt: 1,
  };
  return {
    ...DEFAULT_STATE,
    schemaVersion: 5,
    initialized: true,
    network,
    accounts: [account],
    activeAccountId: account.id,
    localSeeds: { [account.id]: MNEMONIC },
  };
}

describe("migrating a 0.10.3 seed wallet", () => {
  it("shows the standard BIP-86 address on each network", () => {
    const { state, migrated } = migrateState(state0103("testnet4", "mainnet"));
    const [account] = state.accounts;
    expect(migrated).toBe(true);
    expect(state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(identityAddress(account!, "mainnet")).toBe(STANDARD_MAINNET);
    expect(identityAddress(account!, "testnet4")).toBe(STANDARD_TESTNET);
    expect(resolveAccountAddresses(account!, "mainnet").all).toEqual([STANDARD_MAINNET]);
  });

  it("puts the selected network's key in the fields the app reads", () => {
    const onMainnet = migrateState(state0103("testnet4", "mainnet")).state.accounts[0]!;
    expect(onMainnet).toMatchObject(KEYS.mainnet);
    const onTestnet = migrateState(state0103("testnet4", "testnet4")).state.accounts[0]!;
    expect(onTestnet).toMatchObject(KEYS.testnet4);
  });

  it("records the address the old build showed on the other network", () => {
    expect(migrateState(state0103("testnet4", "testnet4")).state.accounts[0]!.legacyLocalKey).toEqual({
      ...KEYS.testnet4,
      btcAddress: LEGACY_MAINNET,
      network: "mainnet",
    });
    expect(migrateState(state0103("mainnet", "mainnet")).state.accounts[0]!.legacyLocalKey).toEqual({
      ...KEYS.mainnet,
      btcAddress: reEncodeTaprootAddress(STANDARD_MAINNET, "testnet4"),
      network: "testnet4",
    });
  });

  it("keeps the phrase, id, label and active wallet, and settles after one pass", () => {
    const first = migrateState(state0103("testnet4", "mainnet")).state;
    expect(first.localSeeds).toEqual({ "local-1": MNEMONIC });
    expect(first.activeAccountId).toBe("local-1");
    expect(first.accounts[0]).toMatchObject({ id: "local-1", label: "Seed Wallet", createdAt: 1 });
    const second = migrateState(structuredClone(first));
    expect(second.migrated).toBe(false);
    expect(second.state).toEqual(first);
  });

  it.each([
    ["missing", {}],
    ["unreadable", { "local-1": "not a phrase" }],
  ])("still loads, and never shows a re-encoded address, when the phrase is %s", (_name, localSeeds) => {
    const { state } = migrateState({ ...state0103("testnet4", "mainnet"), localSeeds });
    const account = state.accounts[0]!;
    expect(account.btcAddress).toBe(STANDARD_TESTNET);
    expect(identityAddress(account, "testnet4")).toBe(STANDARD_TESTNET);
    expect(identityAddress(account, "mainnet")).toBeNull();
  });

  it("leaves Turnkey accounts re-encoding one key across networks", () => {
    const old = state0103("testnet4", "mainnet");
    old.accounts = [{ ...old.accounts[0]!, kind: "turnkey", authMethod: "passkey" }];
    const account = migrateState(old).state.accounts[0]!;
    expect(account.localKeys).toBeUndefined();
    expect(identityAddress(account, "mainnet")).toBe(LEGACY_MAINNET);
  });
});

describe("walletStore with a seed wallet", () => {
  let stored: StoredState;
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("chrome", {
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) } },
    });
    stored = migrateState(state0103("testnet4", "testnet4")).state;
    vi.spyOn(keystore, "read").mockImplementation(async () => structuredClone(stored));
    vi.spyOn(keystore, "write").mockImplementation(async (next) => {
      stored = structuredClone(next) as StoredState;
    });
  });

  it("switches the account's key with the network", async () => {
    await walletStore.setNetwork("mainnet");
    expect(stored.accounts[0]).toMatchObject(KEYS.mainnet);
    await walletStore.setNetwork("testnet4");
    expect(stored.accounts[0]).toMatchObject(KEYS.testnet4);
  });

  it("switches to the previous mainnet address and back", async () => {
    await walletStore.setNetwork("mainnet");
    await walletStore.setViewLegacyLocalKey("local-1", true);
    const viewing = stored.accounts[0]!;
    expect(viewing).toMatchObject({ ...KEYS.testnet4, btcAddress: LEGACY_MAINNET });
    expect(identityAddress(viewing, "mainnet")).toBe(LEGACY_MAINNET);
    // Receive always offers the standard address.
    const receiving = withStandardLocalKey(viewing, "mainnet");
    expect(receiving).toMatchObject(KEYS.mainnet);
    expect(identityAddress(receiving, "mainnet")).toBe(STANDARD_MAINNET);

    // It applies to that network only.
    await walletStore.setNetwork("testnet4");
    expect(stored.accounts[0]).toMatchObject(KEYS.testnet4);

    await walletStore.setNetwork("mainnet");
    await walletStore.setViewLegacyLocalKey("local-1", false);
    expect(stored.accounts[0]).toMatchObject(KEYS.mainnet);
  });

  it("has no previous address for a phrase generated by this version", async () => {
    delete stored.accounts[0]!.legacyLocalKey;
    await walletStore.setNetwork("mainnet");
    await walletStore.setViewLegacyLocalKey("local-1", true);
    expect(stored.accounts[0]).toMatchObject(KEYS.mainnet);
  });
});

describe("legacyLocalKeyFrom", () => {
  it("is the created-on key under the other network's prefix", () => {
    expect(legacyLocalKeyFrom(KEYS, "testnet4")).toMatchObject({ network: "mainnet", btcAddress: LEGACY_MAINNET });
  });
});
