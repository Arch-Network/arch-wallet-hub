import bs58 from "bs58";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkRuns } from "../arch-tx-network";
import { storedNonce } from "../nonce-account";

const NONCE = "bb".repeat(32);
const ACCOUNT = bs58.encode(new Uint8Array(32).fill(5));
const SYSTEM = Array.from({ length: 32 }, () => 0);
const nonceAccount = (nonce = 0xbb, state = 1) => ({
  owner: SYSTEM,
  data: [state, 0, 0, 0, ...Array.from({ length: 32 }, () => 7), ...Array.from({ length: 32 }, () => nonce)],
});
const answer = (reply: unknown) => {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({ json: async () => reply }));
  vi.stubGlobal("fetch", fetch);
  return () => JSON.parse(fetch.mock.calls[0]![1].body);
};
afterEach(() => vi.unstubAllGlobals());

describe("whether the network can run a transaction", () => {
  it("asks for the block it names", async () => {
    const asked = answer({ result: {} });
    expect(await networkRuns("testnet4", { recentBlockhashHex: NONCE, nonceAccount: null })).toBe(true);
    expect(asked()).toMatchObject({ method: "get_block", params: NONCE });
  });

  it("asks for the value in its nonce account instead, when it runs under one", async () => {
    const asked = answer({ result: nonceAccount() });
    expect(await networkRuns("testnet4", { recentBlockhashHex: NONCE, nonceAccount: ACCOUNT })).toBe(true);
    expect(asked()).toMatchObject({ method: "read_account_info", params: Array.from({ length: 32 }, () => 5) });
  });

  it.each([
    ["the account holds another value, as it does on another network", { result: nonceAccount(0xcc) }],
    ["the account was never set up", { result: nonceAccount(0xbb, 0) }],
    ["the account is another program's", { result: { ...nonceAccount(), owner: SYSTEM.map(() => 1) } }],
    ["the account is another size", { result: { owner: SYSTEM, data: [...nonceAccount().data, 0] } }],
    ["there is no such account", { error: { code: 404, message: "account is not in database" } }],
  ])("says no when %s", async (_name, reply) => {
    answer(reply);
    expect(await networkRuns("testnet4", { recentBlockhashHex: NONCE, nonceAccount: ACCOUNT })).toBe(false);
  });

  it.each([{ error: { code: -32000, message: "busy" } }, {}, null, { result: { owner: null, data: null } }])("doesn't know from %j", async (reply) => {
    answer(reply);
    expect(await networkRuns("testnet4", { recentBlockhashHex: NONCE, nonceAccount: ACCOUNT })).toBeNull();
  });
});

it("reads who may use a nonce account", () => {
  expect(storedNonce(nonceAccount())!.authority).toEqual(new Uint8Array(32).fill(7));
});
