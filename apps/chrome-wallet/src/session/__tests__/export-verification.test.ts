import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  ensureClient: vi.fn(),
  openPasskeySessionForAccount: vi.fn(),
}));

vi.mock("../SessionManager", () => ({
  sessionManager: { close: mocks.close, ensureClient: mocks.ensureClient },
}));

vi.mock("../../state/wallet-store", () => ({
  walletStore: { openPasskeySessionForAccount: mocks.openPasskeySessionForAccount },
}));

import { EmailSessionNeededError } from "../ensure-signing-session";
import { verifyFreshlyForExport } from "../export-verification";
import type { WalletAccount } from "../../state/types";

const base = {
  label: "Wallet",
  btcAddress: "bc1ptest",
  archAddress: "arch1test",
  publicKeyHex: "0".repeat(64),
  organizationId: "org-1",
  turnkeyResourceId: "res-1",
  createdAt: 0,
};

const passkey = { ...base, id: "pk", kind: "turnkey", authMethod: "passkey" } as WalletAccount;
const email = {
  ...base,
  id: "em",
  kind: "turnkey",
  authMethod: "email",
  recoveryEmail: "user@example.com",
} as WalletAccount;

describe("verifyFreshlyForExport", () => {
  beforeEach(() => {
    mocks.close.mockReset().mockResolvedValue(undefined);
    // A live session exists -- export must not trust it.
    mocks.ensureClient.mockReset().mockResolvedValue({ live: true });
    mocks.openPasskeySessionForAccount.mockReset().mockResolvedValue(undefined);
  });

  it("re-prompts the passkey even while a signing session is live", async () => {
    await verifyFreshlyForExport(passkey);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.openPasskeySessionForAccount).toHaveBeenCalledWith(passkey);
    expect(mocks.close.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.openPasskeySessionForAccount.mock.invocationCallOrder[0],
    );
  });

  it("asks for a new email code even while a signing session is live", async () => {
    await expect(verifyFreshlyForExport(email)).rejects.toBeInstanceOf(EmailSessionNeededError);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it("uses the session the email code just opened instead of asking again", async () => {
    await verifyFreshlyForExport(email, { emailCodeJustVerified: true });
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.ensureClient).toHaveBeenCalledWith("em");
  });

  it("does not let the email retry flag skip the passkey prompt", async () => {
    await verifyFreshlyForExport(passkey, { emailCodeJustVerified: true });
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.openPasskeySessionForAccount).toHaveBeenCalledTimes(1);
  });

  it("refuses linked wallets", async () => {
    const external = { ...base, id: "ext", kind: "external" } as unknown as WalletAccount;
    await expect(verifyFreshlyForExport(external)).rejects.toThrow(/passkey and email/);
    expect(mocks.close).not.toHaveBeenCalled();
  });
});
