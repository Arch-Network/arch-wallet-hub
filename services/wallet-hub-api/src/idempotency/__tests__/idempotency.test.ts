import { describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { computeRequestHash, consumeIdempotencyKey } from "../idempotency.js";

type Row = {
  id: string;
  app_id: string;
  idempotency_key: string;
  route: string;
  request_hash: string;
  status: "pending" | "succeeded" | "failed";
  response_json: unknown;
  error_json: unknown;
};

/**
 * A table with the (app_id, idempotency_key, route) unique index. A plain
 * INSERT of an existing key throws 23505 the way Postgres does; an
 * `ON CONFLICT ... DO NOTHING` insert returns no row. `beforeInsert` lets a
 * test put a concurrent request's row in between the SELECT and the INSERT.
 */
function fakeTable(opts: { beforeInsert?: (rows: Row[]) => void } = {}) {
  const rows: Row[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      const [appId, key, route, requestHash] = params as string[];
      const match = () => rows.filter((r) => r.app_id === appId && r.idempotency_key === key && r.route === route);
      if (/^\s*SELECT/.test(sql)) return { rows: match(), rowCount: match().length };
      if (/INSERT INTO idempotency_keys/.test(sql)) {
        opts.beforeInsert?.(rows);
        if (match().length > 0) {
          if (/ON CONFLICT \(app_id, idempotency_key, route\) DO NOTHING/.test(sql)) return { rows: [], rowCount: 0 };
          throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
        }
        const row: Row = {
          id: `row-${rows.length + 1}`,
          app_id: appId,
          idempotency_key: key,
          route,
          request_hash: requestHash,
          status: "pending",
          response_json: null,
          error_json: null,
        };
        rows.push(row);
        return { rows: [row], rowCount: 1 };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
  return { rows, client: client as unknown as PoolClient };
}

const base = { appId: "app", key: "k1", route: "POST /v1/turnkey/email-wallets" };

function concurrentRow(status: Row["status"], requestHash: string): (rows: Row[]) => void {
  let done = false;
  return (rows) => {
    if (done) return;
    done = true;
    rows.push({
      id: "winner",
      app_id: base.appId,
      idempotency_key: base.key,
      route: base.route,
      request_hash: requestHash,
      status,
      response_json: status === "succeeded" ? { ok: true } : null,
      error_json: null,
    });
  };
}

describe("consumeIdempotencyKey", () => {
  it("creates a row on first use", async () => {
    const { client, rows } = fakeTable();
    const res = await consumeIdempotencyKey({ client, ...base, requestHash: "h" });
    expect(res.kind).toBe("created");
    expect(rows).toHaveLength(1);
  });

  it("answers the loser of a concurrent first use as in progress, not a unique-violation 500", async () => {
    const { client } = fakeTable({ beforeInsert: concurrentRow("pending", "h") });
    const res = await consumeIdempotencyKey({ client, ...base, requestHash: "h" });
    expect(res).toEqual({ kind: "in_progress", reason: "Request with this Idempotency-Key is still pending" });
  });

  it("answers it the way a sequential duplicate is answered", async () => {
    const sequential = fakeTable();
    await consumeIdempotencyKey({ client: sequential.client, ...base, requestHash: "h" });
    const second = await consumeIdempotencyKey({ client: sequential.client, ...base, requestHash: "h" });

    const raced = fakeTable({ beforeInsert: concurrentRow("pending", "h") });
    const loser = await consumeIdempotencyKey({ client: raced.client, ...base, requestHash: "h" });
    expect(loser).toEqual(second);
  });

  it("still reports a different body as a conflict, and a finished winner as a replay", async () => {
    const conflict = fakeTable({ beforeInsert: concurrentRow("pending", "other") });
    expect((await consumeIdempotencyKey({ client: conflict.client, ...base, requestHash: "h" })).kind).toBe("conflict");

    const replay = fakeTable({ beforeInsert: concurrentRow("succeeded", "h") });
    const res = await consumeIdempotencyKey({ client: replay.client, ...base, requestHash: "h" });
    expect(res).toMatchObject({ kind: "replayed", response: { ok: true } });
  });
});

describe("computeRequestHash", () => {
  const body = { externalUserId: "u1", userEmail: "a@example.com" };

  it("depends on the network the request is for", () => {
    expect(computeRequestHash(body, "mainnet")).not.toBe(computeRequestHash(body, "testnet"));
  });

  it("reads the header the way the routes do", () => {
    expect(computeRequestHash(body, "MAINNET")).toBe(computeRequestHash(body, "mainnet"));
    expect(computeRequestHash(body, undefined)).toBe(computeRequestHash(body, "testnet"));
    expect(computeRequestHash(body, "regtest")).toBe(computeRequestHash(body, "testnet"));
  });

  it("ignores key order", () => {
    expect(computeRequestHash({ a: 1, b: 2 }, "mainnet")).toBe(computeRequestHash({ b: 2, a: 1 }, "mainnet"));
  });
});
