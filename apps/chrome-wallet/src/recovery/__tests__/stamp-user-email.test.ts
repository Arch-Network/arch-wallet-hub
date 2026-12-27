import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAccount } from "../../state/types";

/**
 * SessionManager holds one live session. Opening wallet 2 closes wallet 1.
 * These tests use that rule. A Map of several live sessions would hide it.
 */

const mocks = vi.hoisted(() => ({
  accounts: [] as WalletAccount[],
  clients: new Map<string, any>(),
  liveAccountId: null as string | null,
  opened: [] as string[],
  ensureSigningSessionForAccount: vi.fn(async (account: WalletAccount) => {
    if (mocks.liveAccountId === account.id) return;
    if (account.authMethod === "email") {
      const { EmailSessionNeededError } = await import("../../session/ensure-signing-session");
      throw new EmailSessionNeededError(account);
    }
    mocks.liveAccountId = account.id;
    mocks.opened.push(account.id);
  }),
  ensureClient: vi.fn(async (accountId: string) =>
    mocks.liveAccountId === accountId ? mocks.clients.get(accountId) ?? null : null,
  ),
  getClient: vi.fn((accountId?: string) =>
    accountId && mocks.liveAccountId === accountId ? mocks.clients.get(accountId) ?? null : null,
  ),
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
import {
  RecoveryEmailTokenExpiredError,
  stampTurnkeyUserEmail,
} from "../stamp-user-email";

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

function liveToken(): string {
  const claims = { exp: Math.floor(Date.now() / 1000) + 300 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
}

function expiredToken(): string {
  const claims = { exp: Math.floor(Date.now() / 1000) - 10 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
}

async function stampUntilDone(params: {
  account: WalletAccount;
  verificationToken: string;
  updates: Array<{ organizationId: string; userId: string; userEmail: string }>;
  challengeId: string;
}): Promise<{ signIns: Map<string, number> }> {
  const signIns = new Map<string, number>();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await stampTurnkeyUserEmail(params);
      return { signIns };
    } catch (err) {
      if (!(err instanceof EmailSessionNeededError)) throw err;
      const count = (signIns.get(err.account.id) ?? 0) + 1;
      signIns.set(err.account.id, count);
      if (count > 1) {
        throw new Error(`wallet ${err.account.id} asked for sign-in more than once`);
      }
      mocks.liveAccountId = err.account.id;
      mocks.opened.push(err.account.id);
    }
  }
  throw new Error("email sign-in did not finish");
}

describe("stampTurnkeyUserEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clients.clear();
    mocks.accounts = [];
    mocks.liveAccountId = null;
    mocks.opened = [];
    const store = new Map<string, unknown>();
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: store.get(key) }),
          set: async (items: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(items)) store.set(k, v);
          },
        },
      },
    };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("stamps each sub-org with that wallet's own session", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    const second = account({ id: "a2", organizationId: "org-2" });
    mocks.accounts = [first, second];
    const c1 = clientFor("org-1", null);
    const c2 = clientFor("org-2", null);
    mocks.clients.set("a1", c1);
    mocks.clients.set("a2", c2);

    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: liveToken(),
      updates: [
        { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
        { organizationId: "org-2", userId: "u2", userEmail: "ada@example.com" },
      ],
      challengeId: "chal-two-passkey",
    });

    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(c2.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(mocks.opened).toEqual(["a1", "a2"]);
  });

  it("changes nothing when a required wallet cannot be signed on this device", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    mocks.accounts = [first];
    const c1 = clientFor("org-1", null);
    mocks.clients.set("a1", c1);

    await expect(
      stampTurnkeyUserEmail({
        account: first,
        verificationToken: liveToken(),
        updates: [
          { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
          { organizationId: "org-missing", userId: "u2", userEmail: "ada@example.com" },
        ],
      }),
    ).rejects.toThrow(/cannot update every wallet/);
    expect(c1.updateUserEmail).not.toHaveBeenCalled();
    expect(mocks.opened).toEqual([]);
  });

  it("asks for email sign-in before any write when that wallet has no session", async () => {
    const emailWallet = account({ id: "e1", organizationId: "org-e", authMethod: "email" });
    mocks.accounts = [emailWallet];
    await expect(
      stampTurnkeyUserEmail({
        account: emailWallet,
        verificationToken: liveToken(),
        updates: [{ organizationId: "org-e", userId: "u1", userEmail: "ada@example.com" }],
      }),
    ).rejects.toBeInstanceOf(EmailSessionNeededError);
  });

  it("skips a sub-org that already holds the address", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    mocks.accounts = [first];
    const c1 = clientFor("org-1", "ada@example.com");
    mocks.clients.set("a1", c1);
    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: liveToken(),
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
    mocks.clients.set("a1", c1);
    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: liveToken(),
      updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
    });
    expect(c1.getActivity).toHaveBeenCalled();

    c1.updateUserEmail.mockResolvedValueOnce({ activity: { id: "act-2" } });
    await expect(
      stampTurnkeyUserEmail({
        account: first,
        verificationToken: liveToken(),
        updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
      }),
    ).rejects.toThrow(/Could not update the wallet email/);
  });

  it("signs in an email wallet once, then stamps a passkey wallet", async () => {
    const emailWallet = account({ id: "e1", organizationId: "org-e", authMethod: "email" });
    const passkey = account({ id: "p1", organizationId: "org-p" });
    mocks.accounts = [emailWallet, passkey];
    const ce = clientFor("org-e", null);
    const cp = clientFor("org-p", null);
    mocks.clients.set("e1", ce);
    mocks.clients.set("p1", cp);

    const { signIns } = await stampUntilDone({
      account: emailWallet,
      verificationToken: liveToken(),
      updates: [
        { organizationId: "org-e", userId: "ue", userEmail: "ada@example.com" },
        { organizationId: "org-p", userId: "up", userEmail: "ada@example.com" },
      ],
      challengeId: "chal-email-passkey",
    });

    expect(ce.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(cp.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(signIns.get("e1")).toBe(1);
    expect(mocks.opened).toEqual(["e1", "p1"]);
  });

  it("stamps a passkey wallet, then signs in an email wallet once", async () => {
    const passkey = account({ id: "p1", organizationId: "org-p" });
    const emailWallet = account({ id: "e1", organizationId: "org-e", authMethod: "email" });
    mocks.accounts = [passkey, emailWallet];
    const cp = clientFor("org-p", null);
    const ce = clientFor("org-e", null);
    mocks.clients.set("p1", cp);
    mocks.clients.set("e1", ce);

    const { signIns } = await stampUntilDone({
      account: passkey,
      verificationToken: liveToken(),
      updates: [
        { organizationId: "org-p", userId: "up", userEmail: "ada@example.com" },
        { organizationId: "org-e", userId: "ue", userEmail: "ada@example.com" },
      ],
      challengeId: "chal-passkey-email",
    });

    expect(cp.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(ce.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(signIns.get("e1")).toBe(1);
    expect(mocks.opened.filter((id) => id === "p1")).toHaveLength(1);
  });

  it("signs in each of two email wallets once", async () => {
    const first = account({ id: "e1", organizationId: "org-1", authMethod: "email" });
    const second = account({ id: "e2", organizationId: "org-2", authMethod: "email" });
    mocks.accounts = [first, second];
    const c1 = clientFor("org-1", null);
    const c2 = clientFor("org-2", null);
    mocks.clients.set("e1", c1);
    mocks.clients.set("e2", c2);

    const { signIns } = await stampUntilDone({
      account: first,
      verificationToken: liveToken(),
      updates: [
        { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
        { organizationId: "org-2", userId: "u2", userEmail: "ada@example.com" },
      ],
      challengeId: "chal-two-email",
    });

    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(c2.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(signIns.get("e1")).toBe(1);
    expect(signIns.get("e2")).toBe(1);
  });

  it("resumes after a stop without reopening a wallet that is already done", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    const second = account({ id: "a2", organizationId: "org-2" });
    mocks.accounts = [first, second];
    const c1 = clientFor("org-1", null);
    const c2 = clientFor("org-2", null);
    c2.updateUserEmail.mockRejectedValueOnce(new Error("stopped"));
    mocks.clients.set("a1", c1);
    mocks.clients.set("a2", c2);

    const params = {
      account: first,
      verificationToken: liveToken(),
      updates: [
        { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
        { organizationId: "org-2", userId: "u2", userEmail: "ada@example.com" },
      ],
      challengeId: "chal-stop",
    };
    await expect(stampTurnkeyUserEmail(params)).rejects.toThrow(/stopped/);
    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);

    mocks.opened = [];
    await stampTurnkeyUserEmail(params);
    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);
    expect(c2.updateUserEmail).toHaveBeenCalledTimes(2);
    expect(mocks.opened).not.toContain("a1");
  });

  it("asks for a new code when the verification token expires, and keeps wallets already updated", async () => {
    const first = account({ id: "a1", organizationId: "org-1" });
    const second = account({ id: "a2", organizationId: "org-2" });
    mocks.accounts = [first, second];
    const c1 = clientFor("org-1", null);
    const c2 = clientFor("org-2", null);
    mocks.clients.set("a1", c1);
    mocks.clients.set("a2", c2);

    await stampTurnkeyUserEmail({
      account: first,
      verificationToken: liveToken(),
      updates: [{ organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" }],
      challengeId: "chal-expire",
    });
    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);

    await expect(
      stampTurnkeyUserEmail({
        account: first,
        verificationToken: expiredToken(),
        updates: [
          { organizationId: "org-1", userId: "u1", userEmail: "ada@example.com" },
          { organizationId: "org-2", userId: "u2", userEmail: "ada@example.com" },
        ],
        challengeId: "chal-expire",
      }),
    ).rejects.toBeInstanceOf(RecoveryEmailTokenExpiredError);
    expect(c2.updateUserEmail).not.toHaveBeenCalled();
    expect(c1.updateUserEmail).toHaveBeenCalledTimes(1);
  });
});
