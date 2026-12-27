import bs58 from "bs58";
import { describe, expect, it, vi } from "vitest";
import { fetchArchAccountBalance, fetchAssociatedTokenBalance, fetchMintInfo } from "../arch-rpc";
import type { IndexerClient } from "../indexer";

const TOKEN_PROGRAM = bs58.decode("TokenT4em53UrV4gSvZ3nCS2mZeHaqTLapwt6iZt6Mk");
const address = (byte: number) => bs58.encode(new Uint8Array(32).fill(byte));

/**
 * Answers as the live Hub does: `params` is a list with the address as its one
 * member. The address's 32 bytes as 32 parameters are refused.
 */
function hub(account: object) {
  const rpc = vi.fn(async (_method: string, params: unknown) => {
    const key = Array.isArray(params) && params.length === 1 ? params[0] : null;
    if (!Array.isArray(key) || key.length !== 32) {
      throw new Error("Indexer RPC read_account_info error: `pubkey` must be a 32-byte array, 64-char hex string, or base58 string");
    }
    return account;
  });
  return { rpc } as unknown as IndexerClient;
}

describe("account lookups through the Hub", () => {
  it("read an ARCH balance", async () => {
    const indexer = hub({ lamports: 984_414 });
    expect(await fetchArchAccountBalance(indexer, address(7))).toEqual({ kind: "found", lamports: 984_414n });
  });

  it("read a token balance", async () => {
    const data = new Uint8Array(165);
    data.set(bs58.decode(address(3)), 0);
    data.set(new Uint8Array(32).fill(5), 32);
    new DataView(data.buffer).setBigUint64(64, 1_250_500_000n, true);
    const indexer = hub({ data: [...data], owner: [...TOKEN_PROGRAM] });
    expect(await fetchAssociatedTokenBalance(indexer, address(9), address(3), "05".repeat(32))).toEqual({ kind: "found", amount: 1_250_500_000n });
  });

  it("read a token's decimals", async () => {
    const data = new Uint8Array(82);
    data[44] = 6;
    data[45] = 1;
    expect(await fetchMintInfo(hub({ data: [...data], owner: [...TOKEN_PROGRAM] }), address(3))).toMatchObject({ decimals: 6 });
  });
});
