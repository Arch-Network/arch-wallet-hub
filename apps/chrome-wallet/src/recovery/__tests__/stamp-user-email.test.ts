import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAccount } from "../../state/types";

const mocks = vi.hoisted(() => ({
  accounts: [] as WalletAccount[],
  sessions: new Map<string, any>(),
  ensureSigningSessionForAccount: vi.fn(async () => undefined),
  ensureClient: vi.fn(async (accountId: string) => mocks.sessions.get(accountId) ?? null),
  getClient: vi.fn((accountId?: string) => (accountId ? mocks.sessions.get(accountId) ?? null : null)),
}));

vi.mock("../../state/wallet-store", () => ({
  walletStore: { getState: async () => ({ accounts: mocks.accounts }) },
}));
vi.mock("../../session/ensure-signing-session", async (orig) => ({
  ...(await orig<typeof import("../../session/ensure-signing-session")>()),
  ensureSigningSessionForAccount: mocks.ensureSigningSessionForAccount,
}));
vi.mock("../../session/SessionManager", () => ({
  sessionManager: {
    ensureClient: mocks.ensureClient,
    getClient: mocks.getClient,
  },
}));

import { EmailSessionNeededError } from "../../session/ensure-signing-session";
import { stampTurnkeyUserEmail } from "../stamp-user-email";

function account(partial: Partial<WalletAccount> & Pick<WalletAccount, "id" | "organizationId">): WalletAccount {
  return {
    label: partial.id,
    btcAddress: "tb1p",
    publicKeyHex: "02",
    kind: "turnkey",
    turnkeyResourceId: partial.id,
    authMethod: "passkey",
    createdAt: 1,
    ...partial,
  };
}

function clientFor(org: string, email: string | null) {
  return {
    getUser: vi.fn(async () => ({ user: { userEmail: email } })),
    updateUserEmail: vi.fn(async (input: { organizationId: string }): Promise<{ activity: { id: string; status?: string } }> => {
      expect(input.organizationId).toBe(org);
      return { activity: { id: `act-${org}`, status: "ACTIVITY_STATUS_COMPLETED" } };
    }),
    getActivity: vi.fn(),
  };
}

describe("stampTurnkeyUserEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessions.clear();
    mocks.accounts = [];
  });

  it("stamps each sub-org with that wallet's own session", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    const second = account({ id: "a2", organizationId: "org-2" });
    mocks.accounts = [first, second];
    const c1 = clientFor("org-1", null);
    const c2 = clientFor("org-2", null);
    mocks.sessions.set("a1", c1);
    mocks.sessions.set("a2", c2);

    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: "token",
      updates: [
        { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
        { organizationId: "org-2", userId: "u2", userEmail: "ada@example.com" },
      ],
    });

    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(c2.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(mocks.ensureSigningSessionForAccount).toHaveBeenCalledWith(first);
    expect(mocks.ensureSigningSessionForAccount).toHaveBeenCalledWith(second);
  });

  it("changes nothing when a required wallet cannot be signed on this device", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    mocks.accounts = [first];
    const c1 = clientFor("org-1", null);
    mocks.sessions.set("a1", c1);

    await expect(
      stampTurnkeyUserEmail({
        account: first,
        verificationToken: "token",
        updates: [
          { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
          { organizationId: "org-missing", userId: "u2", userEmail: "ada@example.com" },
        ],
      }),
    ).rejects.toThrow(/cannot update every wallet/);
    expect(c1.updateUserEmail).not.toHaveBeenCalled();
  });

  it("asks for email sign-in before any write when that wallet has no session", async () => {
    const emailWallet = account({ id: "e1", organizationId: "org-e", authMethod: "email" });
    mocks.accounts = [emailWallet];
    await expect(
      stampTurnkeyUserEmail({
        account: emailWallet,
        verificationToken: "token",
        updates: [{ organizationId: "org-e", userId: "u1", userEmail: "ada@example.com" }],
      }),
    ).rejects.toBeInstanceOf(EmailSessionNeededError);
  });

  it("skips a sub-org that already holds the address", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    mocks.accounts = [first];
    const c1 = clientFor("org-1", "ada@example.com");
    mocks.sessions.set("a1", c1);
    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: "token",
      updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
    });
    expect(c1.updateUserEmail).not.toHaveBeenCalled();
  });

  it("polls a pending activity and treats a missing status as not confirmed", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    mocks.accounts = [first];
    const c1 = clientFor("org-1", null);
    c1.updateUserEmail.mockResolvedValueOnce({ activity: { id: "act-1", status: "ACTIVITY_STATUS_PENDING" } });
    c1.getActivity
      .mockResolvedValueOnce({ activity: { status: "ACTIVITY_STATUS_PENDING" } })
      .mockResolvedValueOnce({ activity: { status: "ACTIVITY_STATUS_COMPLETED" } });
    mocks.sessions.set("a1", c1);
    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: "token",
      updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
    });
    expect(c1.getActivity).toHaveBeenCalled();

    c1.updateUserEmail.mockResolvedValueOnce({ activity: { id: "act-2" } });
    await expect(
      stampTurnkeyUserEmail({
        account: first,
        verificationToken: "token",
        updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
      }),
    ).rejects.toThrow(/Could not update the wallet email/);
  });
});
