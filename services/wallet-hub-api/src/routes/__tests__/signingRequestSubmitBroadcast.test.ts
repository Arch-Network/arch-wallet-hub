import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SanitizedMessageUtil, SignatureUtil, SystemInstruction } from "@arch-network/arch-sdk";
import { address as btcAddress } from "bitcoinjs-lib";
import bs58 from "bs58";

/**
 * A broadcast whose reply never arrives must not be reported as a failure:
 * the node may have accepted it, and a "failed" answer is what made users
 * sign a fresh request and send twice. The Hub records the txid with the
 * claim, answers `submitted` with `broadcastStatus: "unknown"`, and GET
 * reconciles the row against the chain by that txid.
 */

type Row = Record<string, any>;
const rows = vi.hoisted(() => new Map<string, Record<string, any>>());

vi.mock("../../db/pool.js", () => ({ getDbPool: () => ({}) }));
vi.mock("../../db/tx.js", () => ({
  withDbTransaction: async (_pool: unknown, cb: (client: unknown) => Promise<unknown>) =>
    cb({
      query: async (sql: string, params: any[]) => {
        // The txid-mismatch path rewrites result_json by id.
        if (/UPDATE signing_requests/.test(sql)) {
          const row = rows.get(params[0]);
          if (row) row.result_json = JSON.parse(params[1]);
        }
        return { rows: [], rowCount: 1 };
      }
    })
}));
vi.mock("../../db/apps.js", async (orig) => ({
  ...(await orig<typeof import("../../db/apps.js")>()),
  getOrCreateUserByExternalId: async () => ({ id: "user-1" })
}));
vi.mock("../../audit/audit.js", () => ({ auditEvent: async () => {} }));
vi.mock("../../db/signingRequests.js", () => ({
  insertSigningRequest: vi.fn(),
  getSigningRequestForApp: async (_c: unknown, p: { id: string }) => {
    const row = rows.get(p.id);
    return row ? structuredClone(row) : null;
  },
  markSigningRequestSubmitted: async (_c: unknown, p: { id: string; submittedSignatureJson: unknown; resultJson?: unknown }) => {
    const row = rows.get(p.id);
    if (!row || row.status !== "pending") return false;
    row.status = "submitted";
    row.submitted_signature_json = p.submittedSignatureJson;
    if (p.resultJson) row.result_json = structuredClone(p.resultJson);
    return true;
  },
  markSigningRequestSucceeded: async (_c: unknown, p: { id: string; resultJson: unknown }) => {
    const row = rows.get(p.id)!;
    row.status = "succeeded";
    row.result_json = structuredClone(p.resultJson);
    return true;
  },
  markSigningRequestFailed: async (_c: unknown, p: { id: string; errorJson: unknown }) => {
    const row = rows.get(p.id)!;
    row.status = "failed";
    row.error_json = structuredClone(p.errorJson);
    return true;
  }
}));
const waitForProcessedTransaction = vi.hoisted(() => vi.fn());
vi.mock("../../arch/arch.js", async (orig) => ({
  ...(await orig<typeof import("../../arch/arch.js")>()),
  createArchRpcClient: () => ({ readAccountInfo: async () => ({}) }),
  waitForProcessedTransaction
}));
// The signature check is covered elsewhere; here any 64 bytes pass.
vi.mock("@noble/curves/secp256k1", async (orig) => {
  const mod = await orig<typeof import("@noble/curves/secp256k1")>();
  return { ...mod, schnorr: { ...mod.schnorr, verify: () => true } };
});

import { registerSessionAuth } from "../../plugins/sessionAuth.js";
import { setNetworkIndexerClient } from "../../indexer/store.js";
import { computeBip322ToSignTaprootSighash } from "../../bitcoin/bip322.js";
import { computeArchTxidHex } from "../../arch/txid.js";
import { registerSigningRequestRoutes } from "../signingRequests.js";

const ID = "11111111-1111-4111-8111-111111111111";
const PAYER = new Uint8Array(32).fill(7);
const RECIPIENT = new Uint8Array(32).fill(9);
const BLOCKHASH = new Uint8Array(32).fill(3);
const SIGNER = btcAddress.toBech32(Buffer.from(PAYER), 1, "tb");
const SIG_HEX = "ab".repeat(64);

function expectedTx() {
  const message = SanitizedMessageUtil.createSanitizedMessage(
    [SystemInstruction.transfer(PAYER, RECIPIENT, 1000n)],
    PAYER,
    BLOCKHASH
  );
  if (typeof message === "string") throw new Error(message);
  return {
    message,
    tx: { version: 0, signatures: [SignatureUtil.adjustSignature(Buffer.from(SIG_HEX, "hex"))], message } as any
  };
}

function seedRow(): Row {
  const { message } = expectedTx();
  const payloadHex = Buffer.from(
    computeBip322ToSignTaprootSighash({
      signerAddress: SIGNER,
      message: Buffer.from(SanitizedMessageUtil.hash(message))
    })
  ).toString("hex");
  const row: Row = {
    id: ID,
    app_id: "app",
    user_id: "user-1",
    status: "pending",
    signer_kind: "external",
    action_type: "arch.transfer",
    payload_to_sign: { payloadHex, signWith: SIGNER, recentBlockhashHex: Buffer.from(BLOCKHASH).toString("hex") },
    display_json: {
      from: { taprootAddress: SIGNER, archAccountAddress: bs58.encode(PAYER) },
      to: { archAccountAddress: bs58.encode(RECIPIENT) },
      lamports: "1000"
    },
    display_hash: "x",
    result_json: null,
    error_json: null,
    expires_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z"
  };
  rows.set(ID, row);
  return row;
}

async function buildServer() {
  const app = Fastify();
  app.decorate("config", {
    SESSION_ENFORCED_ROUTES: "",
    ARCH_RPC_NODE_URL: "http://node.test",
    BTC_MIN_CONFIRMATIONS: 1,
    ARCH_TRANSFER_REQUIRE_ANCHORED_UTXO: false
  } as never);
  app.addHook("onRequest", async (request) => {
    (request as any).app = { appId: "app", apiKeyId: "key", apiKeyPrefix: "p" };
  });
  await app.register(sensible);
  await app.register(registerSessionAuth);
  await app.register(registerSigningRequestRoutes, { prefix: "/v1" });
  await app.ready();
  return app;
}

const submit = (app: Awaited<ReturnType<typeof buildServer>>) =>
  app.inject({
    method: "POST",
    url: `/v1/signing-requests/${ID}/submit`,
    payload: { externalUserId: "u", signature64Hex: SIG_HEX }
  });

describe("POST /signing-requests/:id/submit broadcast outcomes", () => {
  const nodeFetch = vi.fn();
  const expectedTxid = computeArchTxidHex(expectedTx().tx);

  beforeEach(() => {
    rows.clear();
    seedRow();
    setNetworkIndexerClient("testnet", {} as any);
    waitForProcessedTransaction.mockReset();
    nodeFetch.mockReset();
    vi.stubGlobal("fetch", nodeFetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers submitted with the txid when the node's reply is lost, and GET then reconciles it", async () => {
    nodeFetch.mockRejectedValue(new TypeError("fetch failed"));
    const app = await buildServer();

    const res = await submit(app);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("submitted");
    expect(body.result).toMatchObject({ txidHex: expectedTxid, broadcastStatus: "unknown" });
    expect(nodeFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(nodeFetch.mock.calls[0][1].body).method).toBe("send_transaction");

    // Not marked failed; the txid is on the row for reconcile.
    expect(rows.get(ID)).toMatchObject({ status: "submitted", error_json: null });
    expect(rows.get(ID)!.result_json.txidHex).toBe(expectedTxid);

    // Still in flight: GET keeps it submitted.
    waitForProcessedTransaction.mockResolvedValueOnce(undefined);
    let get = await app.inject({ method: "GET", url: `/v1/signing-requests/${ID}` });
    expect(get.json().status).toBe("submitted");

    // Landed: GET resolves it by the recorded txid.
    waitForProcessedTransaction.mockResolvedValueOnce({ status: { type: "processed" } });
    get = await app.inject({ method: "GET", url: `/v1/signing-requests/${ID}` });
    expect(waitForProcessedTransaction).toHaveBeenLastCalledWith(expect.objectContaining({ txid: expectedTxid }));
    expect(get.json().status).toBe("succeeded");
    expect(get.json().result.txidHex).toBe(expectedTxid);
    await app.close();
  });

  it("records the txid before broadcasting, so a reply that never comes still leaves it reconcilable", async () => {
    let rowAtBroadcast: Row | undefined;
    nodeFetch.mockImplementation(async () => {
      rowAtBroadcast = structuredClone(rows.get(ID));
      return new Response("bad gateway", { status: 502 });
    });
    const app = await buildServer();
    const res = await submit(app);
    expect(res.json()).toMatchObject({ status: "submitted", result: { broadcastStatus: "unknown" } });
    expect(rowAtBroadcast).toMatchObject({ status: "submitted", result_json: { txidHex: expectedTxid } });
    await app.close();
  });

  it("marks the request failed and answers 422 when the node rejects the transaction", async () => {
    nodeFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: -32000, message: "insufficient funds" } }), { status: 200 })
    );
    const app = await buildServer();
    const res = await submit(app);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain("insufficient funds");
    expect(rows.get(ID)).toMatchObject({ status: "failed", error_json: { phase: "broadcast", txidHex: expectedTxid } });
    expect(waitForProcessedTransaction).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers submitted with broadcastStatus accepted when the node takes it but it is not processed yet", async () => {
    nodeFetch.mockResolvedValue(new Response(JSON.stringify({ result: expectedTxid }), { status: 200 }));
    waitForProcessedTransaction.mockResolvedValue(undefined);
    const app = await buildServer();
    const res = await submit(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "submitted", result: { txidHex: expectedTxid, broadcastStatus: "accepted" } });
    await app.close();
  });

  it("answers succeeded once the node reports it processed", async () => {
    nodeFetch.mockResolvedValue(new Response(JSON.stringify({ result: expectedTxid }), { status: 200 }));
    waitForProcessedTransaction.mockResolvedValue({ status: { type: "processed" } });
    const app = await buildServer();
    const res = await submit(app);
    expect(res.json()).toMatchObject({ status: "succeeded", result: { txidHex: expectedTxid } });
    expect(rows.get(ID)!.status).toBe("succeeded");
    await app.close();
  });
});
