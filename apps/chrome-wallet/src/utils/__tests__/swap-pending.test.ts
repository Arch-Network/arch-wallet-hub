import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  TESTNET_CONFIG,
  TransactionPendingError,
  computeRuntimeTxid,
  configureEngine,
  isTransactionPendingError,
  submitAndConfirm,
  submitRfqSwap,
  waitForConfirmation,
  type RuntimeTransaction,
} from "@arch/swap-engine";

/**
 * A swap whose outcome is unknown must surface as `TransactionPendingError`
 * (pending), never as a plain failure: the Swap page shows plain errors
 * and re-enables "Confirm swap", which sent the same swap twice.
 */

/** A testnet transfer and the txid the node assigned it. */
const FIXTURE_TXID = "4b7d7f37ce6abc4a7530705820f938ffffc9ea7535225609fa14a86c05d75299";
const FIXTURE_TX: RuntimeTransaction = {
  version: 0,
  signatures: [[67,42,167,51,145,95,54,203,122,50,66,126,69,82,100,214,161,109,142,167,90,202,122,18,91,139,91,203,125,189,79,174,138,45,73,134,35,190,248,118,189,207,43,32,200,173,27,22,64,252,72,140,89,67,85,161,126,15,18,82,157,142,255,142]],
  message: {
    header: { num_required_signatures: 1, num_readonly_signed_accounts: 0, num_readonly_unsigned_accounts: 1 },
    account_keys: [
      [143,58,112,154,16,27,165,149,203,184,189,107,103,151,194,152,97,160,238,162,54,149,27,163,83,108,198,227,136,117,203,149],
      [92,219,125,140,59,190,186,166,113,50,224,229,206,206,86,251,181,213,9,192,239,94,158,79,181,50,21,165,86,138,42,249],
      [49,181,211,15,90,67,145,215,141,197,73,101,29,237,36,118,202,10,75,160,111,84,152,92,177,209,81,250,107,232,7,22],
    ],
    recent_blockhash: [93,160,134,95,24,99,62,14,139,97,105,11,79,150,236,20,103,169,132,192,44,142,223,164,251,223,137,22,35,229,203,125],
    instructions: [{ program_id_index: 2, accounts: [0, 1], data: [61,34,117,155,75,34,123,208,192,30,249,207,37,0,0,0] }],
  },
};

const rpcReply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  configureEngine({
    networkId: "testnet",
    transport: { indexerBaseUrl: "https://indexer.test" },
    prices: { getBtcUsdPrice: async () => 1 },
    debugLogsEnabled: false,
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("computeRuntimeTxid", () => {
  it("matches the txid the Arch node assigned", async () => {
    await expect(computeRuntimeTxid(FIXTURE_TX)).resolves.toBe(FIXTURE_TXID);
  });
});

describe("waitForConfirmation", () => {
  const fast = { maxAttempts: 2, intervalMs: 0 };

  it("throws TransactionPendingError with the txid when the budget runs out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => rpcReply({ jsonrpc: "2.0", id: 1, result: null })));
    const err = await waitForConfirmation("abc", fast).catch((e) => e);
    expect(isTransactionPendingError(err)).toBe(true);
    expect(err).toMatchObject({ txid: "abc", reason: "not-confirmed" });
  });

  it("throws TransactionPendingError when the indexer is unreachable throughout", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const err = await waitForConfirmation("abc", fast).catch((e) => e);
    expect(err).toMatchObject({ txid: "abc", reason: "status-unavailable" });
  });

  it("throws a plain error only when the chain reports failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => rpcReply({ jsonrpc: "2.0", id: 1, result: { status: { type: "Failed", message: "slippage" } } })),
    );
    const err = await waitForConfirmation("abc", fast).catch((e) => e);
    expect(isTransactionPendingError(err)).toBe(false);
    expect(err.message).toBe("slippage");
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await expect(waitForConfirmation("abc", { ...fast, signal: controller.signal })).rejects.toThrow("stop");
  });

  it("stops immediately when aborted while a status fetch is in flight", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        controller.abort(new Error("switched network"));
        return rpcReply({ jsonrpc: "2.0", id: 1, result: { status: { type: "Processed" } } });
      }),
    );
    await expect(
      waitForConfirmation("abc", { ...fast, signal: controller.signal }),
    ).rejects.toThrow("switched network");
  });
});

describe("submitAndConfirm", () => {
  it("reports a lost send_transaction reply as pending with the locally computed txid", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bad gateway", { status: 502 })));
    const err = await submitAndConfirm(FIXTURE_TX).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionPendingError);
    expect(err).toMatchObject({ txid: FIXTURE_TXID, reason: "submit-unanswered" });
  });

  it("reports a network error on send as pending too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const err = await submitAndConfirm(FIXTURE_TX).catch((e) => e);
    expect(err).toMatchObject({ txid: FIXTURE_TXID, reason: "submit-unanswered" });
  });

  it.each([
    ["an arch-indexer upstream transport error (-32001)", { code: -32001, message: "upstream call to send_transaction failed" }],
    ["a validator gossip forwarding error (1007)", { code: 1007, message: "Gossip publish error" }],
    ["a duplicate-in-pool error (TxExists)", { code: -32600, message: "transaction already exists in pool" }],
  ])("reports %s as pending with the local txid", async (_label, rpcErr) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => rpcReply({ jsonrpc: "2.0", id: 1, error: rpcErr })),
    );
    const err = await submitAndConfirm(FIXTURE_TX).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionPendingError);
    expect(err).toMatchObject({ txid: FIXTURE_TXID, reason: "submit-unanswered" });
  });

  it("reports an empty or null send_transaction result as pending with the local txid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => rpcReply({ jsonrpc: "2.0", id: 1, result: null })),
    );
    const err = await submitAndConfirm(FIXTURE_TX).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionPendingError);
    expect(err).toMatchObject({ txid: FIXTURE_TXID, reason: "submit-unanswered" });
  });

  it("treats a validator rejection as a definitive failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => rpcReply({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "insufficient funds" } })),
    );
    const err = await submitAndConfirm(FIXTURE_TX).catch((e) => e);
    expect(isTransactionPendingError(err)).toBe(false);
    expect(err.message).toContain("insufficient funds");
  });
});

describe("submitRfqSwap", () => {
  const tx = { version: 0, signatures: [[1, 2, 3]], message: FIXTURE_TX.message };

  it.each([
    ["a 502", async () => new Response("bad gateway", { status: 502 })],
    ["a network error", async () => { throw new TypeError("fetch failed"); }],
    ["an unreadable body", async () => new Response("<html>", { status: 200 })],
  ])("reports %s as pending without a txid", async (_label, impl) => {
    vi.stubGlobal("fetch", vi.fn(impl));
    const err = await submitRfqSwap(TESTNET_CONFIG, "q1", tx).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionPendingError);
    expect(err).toMatchObject({ txid: null, reason: "submit-unanswered" });
  });

  it("keeps a 4xx as a definitive failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("quote expired", { status: 410 })));
    const err = await submitRfqSwap(TESTNET_CONFIG, "q1", tx).catch((e) => e);
    expect(isTransactionPendingError(err)).toBe(false);
    expect(err.message).toContain("HTTP 410");
  });
});
