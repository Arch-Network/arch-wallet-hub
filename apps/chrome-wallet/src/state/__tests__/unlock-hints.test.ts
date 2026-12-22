import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keystore } from "../../crypto/keystore";
import { deriveLocalTaprootAccounts } from "../../crypto/local-seed";
import { DEFAULT_STATE, type StoredState, type WalletAccount } from "../types";
import { hasRecoverableAccountHint, hasSeedWalletHint } from "../account-hints";
import { migrateState } from "../wallet-migrations";
import { walletStore } from "../wallet-store";
import { provideVault } from "../vault-client";
import { walletVault } from "../wallet-vault";

provideVault(walletVault);

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const localKeys = deriveLocalTaprootAccounts(MNEMONIC);
const seed: WalletAccount = {
  id: "local-1",
  label: "Seed Wallet",
  ...localKeys.testnet4,
  localKeys,
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 1,
};
const passkey: WalletAccount = { ...seed, id: "res-1", kind: "turnkey", authMethod: "passkey", localKeys: undefined };

const stateWith = (...accounts: WalletAccount[]): StoredState => ({
  ...DEFAULT_STATE,
  initialized: true,
  accounts,
  activeAccountId: accounts[0]!.id,
  localSeeds: { "local-1": MNEMONIC },
});

describe("what the Unlock screen can know about a locked keystore", () => {
  beforeEach(() => {
    const local: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: async (key: string) => (key in local ? { [key]: local[key] } : {}),
          set: async (data: object) => void Object.assign(local, data),
          remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete local[k]),
        },
      },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is unknown until something records it", async () => {
    expect(await hasSeedWalletHint()).toBeNull();
  });

  it.each([
    ["seed only", [seed], { recoverable: false, seed: true }],
    ["passkey only", [passkey], { recoverable: true, seed: false }],
    ["both", [passkey, seed], { recoverable: true, seed: true }],
  ])("is recorded by unlocking: %s", async (_name, accounts, expected) => {
    // Already on the current schema, as after an upgrade while unlocked.
    vi.spyOn(keystore, "unlock").mockResolvedValue(migrateState(stateWith(...accounts)).state);
    const write = vi.spyOn(keystore, "write");
    await walletStore.unlock("password");
    expect(write).not.toHaveBeenCalled();
    expect({ recoverable: await hasRecoverableAccountHint(), seed: await hasSeedWalletHint() }).toEqual(expected);
  });

  it("is recorded by onboarding and cleared by a reset", async () => {
    vi.spyOn(keystore, "seal").mockResolvedValue();
    vi.spyOn(keystore, "wipe").mockResolvedValue();
    await walletStore.completeOnboarding("password", seed, "testnet4", { localMnemonic: MNEMONIC });
    expect(await hasSeedWalletHint()).toBe(true);
    await walletStore.reset();
    expect(await hasSeedWalletHint()).toBeNull();
  });
});
