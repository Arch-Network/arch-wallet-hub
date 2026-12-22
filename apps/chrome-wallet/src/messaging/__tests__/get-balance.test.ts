import { describe, expect, it, vi } from "vitest";
import type { WalletAccount } from "../../state/types";
import { HubIndexerError } from "../../utils/hub-error";
import { HubRateLimitError } from "../../utils/hub-rate-limit";
import { readProviderBalance } from "../get-balance";

const ACCOUNT = { archAddress: "ArchAddr", publicKeyHex: "" } as WalletAccount;

function indexer(getAccountSummary: (address: string) => Promise<any>) {
  return async () => ({ getAccountSummary: vi.fn(getAccountSummary) });
}

describe("readProviderBalance", () => {
  it("returns lamports and ARCH as plain decimal strings", async () => {
    const read = vi.fn(async () => ({ address: "ArchAddr", lamports_balance: 1_234_500_000_001 }));
    await expect(readProviderBalance(ACCOUNT, indexer(read))).resolves.toEqual({
      lamports: "1234500000001",
      arch: "1234.500000001",
    });
    expect(read).toHaveBeenCalledWith("ArchAddr");
  });

  it("an address the indexer has never seen holds 0", async () => {
    const notFound = new HubIndexerError("Indexer error 404 Not Found", { status: 502, upstreamStatus: 404 });
    await expect(
      readProviderBalance(ACCOUNT, indexer(async () => Promise.reject(notFound))),
    ).resolves.toEqual({ lamports: "0", arch: "0" });
  });

  it.each([
    ["an indexer failure", new HubIndexerError("exploded at https://internal", { status: 502, upstreamStatus: 500 }), /^Couldn't load the balance\./],
    ["a rate limit", new HubRateLimitError(20_000), /^Too many requests while loading the balance\./],
  ])("%s rejects with a safe message instead of 0", async (_name, error, message) => {
    await expect(
      readProviderBalance(ACCOUNT, indexer(async () => Promise.reject(error))),
    ).rejects.toThrow(message);
  });

  it.each([1.5, -1, "12"])("rejects an unusable balance (%j)", async (lamports_balance) => {
    await expect(
      readProviderBalance(ACCOUNT, indexer(async () => ({ lamports_balance }))),
    ).rejects.toThrow("Couldn't read the balance");
  });

  it("rejects for an account with no Arch address, without a request", async () => {
    const getIndexer = vi.fn();
    await expect(
      readProviderBalance({ archAddress: "", publicKeyHex: "" } as WalletAccount, getIndexer),
    ).rejects.toThrow("no Arch address");
    expect(getIndexer).not.toHaveBeenCalled();
  });
});
