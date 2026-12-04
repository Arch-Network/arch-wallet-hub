import crypto from "node:crypto";
import type { PoolClient } from "pg";
import {
  getIdempotencyRow,
  insertIdempotencyRow,
  type IdempotencyRow
} from "../db/queries.js";

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function sha256Hex(input: string) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/**
 * The hash a reused Idempotency-Key must match. The network the request is
 * for (`x-network`, read the way the routes read it: `mainnet` or else
 * testnet) is part of it, since the same body makes a different wallet on
 * each network.
 */
export function computeRequestHash(body: unknown, networkHeader?: string | string[]) {
  const network = typeof networkHeader === "string" && networkHeader.toLowerCase() === "mainnet" ? "mainnet" : "testnet";
  return sha256Hex(stableStringify({ body, network }));
}

export type ConsumeIdempotencyKeyResult =
  | { kind: "created"; row: IdempotencyRow }
  | { kind: "replayed"; row: IdempotencyRow; response: unknown }
  | { kind: "conflict"; reason: string }
  | { kind: "in_progress"; reason: string }
  | { kind: "failed"; reason: string; error: unknown | null };

export async function consumeIdempotencyKey(params: {
  client: PoolClient;
  appId: string;
  key: string;
  route: string;
  requestHash: string;
}): Promise<ConsumeIdempotencyKeyResult> {
  const lookup = { appId: params.appId, key: params.key, route: params.route };
  let existing = await getIdempotencyRow(params.client, lookup);

  if (!existing) {
    const row = await insertIdempotencyRow(params.client, { ...lookup, requestHash: params.requestHash });
    if (row) return { kind: "created", row };
    // A concurrent first use inserted it between our read and our insert;
    // answer as a sequential duplicate would be answered.
    existing = await getIdempotencyRow(params.client, lookup);
    if (!existing) {
      return { kind: "in_progress", reason: "Request with this Idempotency-Key is still pending" };
    }
  }

  if (existing.request_hash !== params.requestHash) {
    return {
      kind: "conflict",
      reason: "Idempotency-Key reuse with different request body"
    };
  }

  if (existing.status === "succeeded") {
    return { kind: "replayed", row: existing, response: existing.response_json };
  }

  if (existing.status === "pending") {
    return { kind: "in_progress", reason: "Request with this Idempotency-Key is still pending" };
  }

  return { kind: "failed", reason: "Previous attempt failed", error: existing.error_json };
}
