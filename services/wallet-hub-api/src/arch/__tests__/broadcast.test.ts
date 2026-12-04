import { describe, expect, it, vi } from "vitest";
import { broadcastArchTransaction } from "../broadcast.js";
import { archTxidFields, computeArchTxidHex } from "../txid.js";

/** A testnet transfer as `get_processed_transaction` returned it, with the node's txid. */
const FIXTURE = {
  txid: "4b7d7f37ce6abc4a7530705820f938ffffc9ea7535225609fa14a86c05d75299",
  tx: {
    version: 0,
    signatures: [[67,42,167,51,145,95,54,203,122,50,66,126,69,82,100,214,161,109,142,167,90,202,122,18,91,139,91,203,125,189,79,174,138,45,73,134,35,190,248,118,189,207,43,32,200,173,27,22,64,252,72,140,89,67,85,161,126,15,18,82,157,142,255,142]],
    message: {
      header: { num_required_signatures: 1, num_readonly_signed_accounts: 0, num_readonly_unsigned_accounts: 1 },
      account_keys: [
        [143,58,112,154,16,27,165,149,203,184,189,107,103,151,194,152,97,160,238,162,54,149,27,163,83,108,198,227,136,117,203,149],
        [92,219,125,140,59,190,186,166,113,50,224,229,206,206,86,251,181,213,9,192,239,94,158,79,181,50,21,165,86,138,42,249],
        [49,181,211,15,90,67,145,215,141,197,73,101,29,237,36,118,202,10,75,160,111,84,152,92,177,209,81,250,107,232,7,22]
      ],
      recent_blockhash: [93,160,134,95,24,99,62,14,139,97,105,11,79,150,236,20,103,169,132,192,44,142,223,164,251,223,137,22,35,229,203,125],
      instructions: [{ program_id_index: 2, accounts: [0, 1], data: [61,34,117,155,75,34,123,208,192,30,249,207,37,0,0,0] }]
    }
  }
};

function fixtureTx() {
  const m = FIXTURE.tx.message;
  return {
    version: FIXTURE.tx.version,
    signatures: FIXTURE.tx.signatures.map((s) => Uint8Array.from(s)),
    message: {
      header: m.header,
      account_keys: m.account_keys.map((k) => Uint8Array.from(k)),
      recent_blockhash: Uint8Array.from(m.recent_blockhash),
      instructions: m.instructions.map((i) => ({ ...i, data: Uint8Array.from(i.data) }))
    }
  } as any;
}

describe("computeArchTxidHex", () => {
  it("matches the txid the Arch node assigned", () => {
    expect(computeArchTxidHex(fixtureTx())).toBe(FIXTURE.txid);
  });

  it("covers the signatures, not just the message", () => {
    const tx = fixtureTx();
    tx.signatures[0][0] ^= 1;
    expect(computeArchTxidHex(tx)).not.toBe(FIXTURE.txid);
  });

  it("derives the base58 form", () => {
    const f = archTxidFields(FIXTURE.txid);
    expect(f.txidHex).toBe(FIXTURE.txid);
    expect(f.txid).toBe(f.txidBase58);
    expect(f.txidBase58).toMatch(/^[1-9A-HJ-NP-Za-km-z]{43,44}$/);
  });
});

describe("broadcastArchTransaction", () => {
  const call = (fetchImpl: typeof fetch) =>
    broadcastArchTransaction({ nodeUrl: "http://node.test", tx: fixtureTx(), timeoutMs: 50, fetchImpl });
  const reply = (status: number, body: string) => vi.fn(async () => new Response(body, { status })) as any;

  it("posts send_transaction with byte arrays as JSON arrays", async () => {
    const fetchImpl = reply(200, JSON.stringify({ result: FIXTURE.txid }));
    await expect(call(fetchImpl)).resolves.toEqual({ kind: "accepted", txidHex: FIXTURE.txid });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.method).toBe("send_transaction");
    expect(body.params.signatures[0]).toEqual(FIXTURE.tx.signatures[0]);
    expect(body.params.message.recent_blockhash).toEqual(FIXTURE.tx.message.recent_blockhash);
  });

  it("treats a JSON-RPC error as a rejection", async () => {
    const out = await call(reply(200, JSON.stringify({ error: { code: -32000, message: "insufficient funds" } })));
    expect(out).toEqual({ kind: "rejected", message: "insufficient funds", code: -32000 });
  });

  it("treats a 4xx as a rejection", async () => {
    expect((await call(reply(429, "slow down"))).kind).toBe("rejected");
  });

  it.each([
    ["a network error", vi.fn(async () => { throw new TypeError("fetch failed"); })],
    ["a gateway 502", reply(502, "bad gateway")],
    ["a 408", reply(408, "")],
    ["an internal JSON-RPC error", reply(200, JSON.stringify({ error: { code: -32603, message: "internal" } }))],
    ["an arch-indexer upstream transport error (-32001)", reply(200, JSON.stringify({ error: { code: -32001, message: "upstream call to send_transaction failed: timed out" } }))],
    ["a validator gossip forwarding error (1007)", reply(200, JSON.stringify({ error: { code: 1007, message: "Gossip publish error" } }))],
    ["a duplicate-in-pool error (TxExists)", reply(200, JSON.stringify({ error: { code: -32600, message: "transaction already exists in pool" } }))],
    ["an unreadable reply", reply(200, "<html>")],
    ["a reply without a txid", reply(200, JSON.stringify({ result: null }))]
  ])("treats %s as unknown, not failed", async (_label, fetchImpl) => {
    expect((await call(fetchImpl as any)).kind).toBe("unknown");
  });

  it("times out a node that never answers", async () => {
    const hang = vi.fn((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      })
    ) as any;
    const out = await call(hang);
    expect(out).toEqual({ kind: "unknown", message: "Arch node did not answer in time" });
  });
});
