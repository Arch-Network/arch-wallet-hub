import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { walletStore } from "../wallet-store";
import { provideVault } from "../vault-client";
import { walletVault } from "../wallet-vault";
import { keystore } from "../../crypto/keystore";
import { sessionManager } from "../../session/SessionManager";
import { DEFAULT_SITE_PERMISSIONS, DEFAULT_STATE, type AppState, type WalletAccount } from "../types";

provideVault(walletVault);

const INSTALL_ID_KEY = "arch_wallet_install_id";

function turnkey(overrides: Partial<WalletAccount> = {}): WalletAccount {
  return {
    id: "res-a",
    label: "Main",
    btcAddress: "tb1qmain",
    publicKeyHex: "02" + "aa".repeat(32),
    kind: "turnkey",
    turnkeyResourceId: "res-a",
    organizationId: "org-a",
    authMethod: "passkey",
    passkeyCredentialId: "old-cred",
    recoveryEmail: "a@example.com",
    createdAt: 1,
    ...overrides,
  } as WalletAccount;
}

function external(): WalletAccount {
  return {
    id: "linked-1",
    label: "Xverse",
    btcAddress: "tb1pxverse",
    publicKeyHex: "",
    kind: "external",
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "external",
    externalProvider: "xverse",
    linkedWalletId: "linked-1",
    createdAt: 2,
  } as WalletAccount;
}

function seededState(): AppState {
  return {
    ...DEFAULT_STATE,
    initialized: true,
    locked: false,
    network: "mainnet",
    accounts: [turnkey(), external(), turnkey({
      id: "res-b",
      label: "Savings",
      turnkeyResourceId: "res-b",
      organizationId: "org-b",
      publicKeyHex: "02" + "bb".repeat(32),
      authMethod: "email",
      passkeyCredentialId: undefined,
    })],
    activeAccountId: "linked-1",
    contacts: [{ address: "tb1qfriend", network: "mainnet", label: "Friend", createdAt: 1, updatedAt: 1 } as any],
    connectedSites: {
      "https://dapp.example": {
        origin: "https://dapp.example",
        connectedAt: 1,
        accountId: "res-a",
        permissions: { ...DEFAULT_SITE_PERMISSIONS },
      } as any,
    },
    hubBaseUrl: "https://hub.arch.network",
  };
}

describe("walletStore account upserts and resets", () => {
  let stored: AppState | null;
  let local: Record<string, unknown>;

  beforeEach(() => {
    stored = seededState();
    local = { [INSTALL_ID_KEY]: "install-old" };
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: local[key] })),
          set: vi.fn(async (data: Record<string, unknown>) => { Object.assign(local, data); }),
          remove: vi.fn(async (key: string) => { delete local[key]; }),
        },
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
      },
    });
    vi.spyOn(keystore, "read").mockImplementation(async () =>
      stored ? structuredClone(stored) : null,
    );
    vi.spyOn(keystore, "write").mockImplementation(async (s: unknown) => {
      stored = structuredClone(s as AppState);
    });
    vi.spyOn(keystore, "seal").mockImplementation(async (_pw: string, s: unknown) => {
      stored = structuredClone(s as AppState);
    });
    vi.spyOn(keystore, "wipe").mockImplementation(async () => {
      stored = null;
    });
    vi.spyOn(sessionManager, "close").mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("recoverAccount replaces the recovered wallet and keeps everything else", async () => {
    await walletStore.recoverAccount(turnkey({
      label: "Recovered 0xmain",
      passkeyCredentialId: "new-cred",
      createdAt: 999,
    }));

    expect(keystore.seal).not.toHaveBeenCalled();
    const s = stored!;
    expect(s.accounts.map((a) => a.id)).toEqual(["res-a", "linked-1", "res-b"]);
    const recovered = s.accounts[0]!;
    expect(recovered.passkeyCredentialId).toBe("new-cred");
    // The user's own name and creation time survive recovery.
    expect(recovered.label).toBe("Main");
    expect(recovered.createdAt).toBe(1);
    expect(s.activeAccountId).toBe("res-a");
    expect(s.network).toBe("mainnet");
    expect(s.contacts).toHaveLength(1);
    expect(s.connectedSites["https://dapp.example"]?.accountId).toBe("res-a");
    expect(s.hubBaseUrl).toBe("https://hub.arch.network");
  });

  it("recoverAccount matches a row stored under Turnkey's wallet id and moves its sites", async () => {
    stored!.accounts[0] = turnkey({ id: "tk-wallet-id", turnkeyResourceId: "tk-wallet-id" });
    stored!.connectedSites["https://dapp.example"]!.accountId = "tk-wallet-id";

    await walletStore.recoverAccount(turnkey({ label: "Recovered" }));

    const s = stored!;
    expect(s.accounts.map((a) => a.id)).toEqual(["res-a", "linked-1", "res-b"]);
    expect(s.connectedSites["https://dapp.example"]?.accountId).toBe("res-a");
  });

  it("recoverAccount adds a wallet that isn't on the device yet", async () => {
    await walletStore.recoverAccount(turnkey({
      id: "res-c",
      turnkeyResourceId: "res-c",
      organizationId: "org-c",
      publicKeyHex: "02" + "cc".repeat(32),
      label: "Recovered c",
    }));

    const s = stored!;
    expect(s.accounts.map((a) => a.id)).toEqual(["res-a", "linked-1", "res-b", "res-c"]);
    expect(s.activeAccountId).toBe("res-c");
    expect(s.accounts[3]!.label).toBe("Recovered c");
    expect(sessionManager.close).toHaveBeenCalled();
  });

  it("addAccount replaces an account whose id already exists instead of duplicating it", async () => {
    await walletStore.addAccount({ ...external(), label: "Xverse again" });

    const s = stored!;
    expect(s.accounts.filter((a) => a.id === "linked-1")).toHaveLength(1);
    expect(s.accounts).toHaveLength(3);
    expect(s.accounts.find((a) => a.id === "linked-1")!.label).toBe("Xverse again");
    expect(s.activeAccountId).toBe("linked-1");

    await walletStore.forgetAccount("linked-1");
    expect(stored!.accounts.map((a) => a.id)).toEqual(["res-a", "res-b"]);
  });

  it("reset rotates the install id", async () => {
    await walletStore.reset();
    expect(stored).toBeNull();
    expect(typeof local[INSTALL_ID_KEY]).toBe("string");
    expect(local[INSTALL_ID_KEY]).not.toBe("install-old");
    expect(await walletStore.getInstallId()).toBe(local[INSTALL_ID_KEY]);
  });

  it("forgetting the last wallet rotates the install id; forgetting one of several does not", async () => {
    await walletStore.forgetAccount("res-b");
    expect(local[INSTALL_ID_KEY]).toBe("install-old");
    await walletStore.forgetAccount("linked-1");
    expect(local[INSTALL_ID_KEY]).toBe("install-old");
    await walletStore.forgetAccount("res-a");
    expect(stored).toBeNull();
    expect(local[INSTALL_ID_KEY]).not.toBe("install-old");
  });
});
