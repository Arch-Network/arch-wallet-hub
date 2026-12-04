import type { RuntimeTransaction } from "@arch-network/arch-sdk";

/**
 * How long the Hub waits for the node to answer `send_transaction`. The
 * arch-sdk's own RPC fetch has no timeout, so a stalled node would hold
 * the submit request open until the client gave up.
 */
export const ARCH_BROADCAST_TIMEOUT_MS = 10_000;

/**
 * - `accepted`: the node returned a txid.
 * - `rejected`: the node (or a gateway in front of it) refused the
 *   transaction before accepting it. Nothing was broadcast.
 * - `unknown`: the request may have reached the node and been accepted —
 *   a timeout, a dropped connection, a 5xx, an unreadable reply. Callers
 *   must not report this as a failure: the transaction can still land.
 */
export type ArchBroadcastOutcome =
  | { kind: "accepted"; txidHex: string }
  | { kind: "rejected"; message: string; code?: number; httpStatus?: number }
  | { kind: "unknown"; message: string };

/** JSON-RPC "Internal error": the node failed somewhere, possibly after accepting. */
const JSON_RPC_INTERNAL_ERROR = -32603;
/** arch-indexer / bootnode transport error forwarding `send_transaction` to the upstream node. */
const INDEXER_UPSTREAM_ERROR = -32001;
/** Arch validator `RpcTransactionError::GossipError` forwarding from a non-leader to the leader. */
const VALIDATOR_GOSSIP_ERROR = 1007;

function isAmbiguousRpcError(code: number | undefined, message: string): boolean {
  if (
    code === JSON_RPC_INTERNAL_ERROR ||
    code === INDEXER_UPSTREAM_ERROR ||
    code === VALIDATOR_GOSSIP_ERROR
  ) {
    return true;
  }
  // Validator `TransactionPoolError::TxExists` returns -32600 "transaction already exists in pool":
  // the transaction is already in flight and must be reconciled rather than rejected.
  return /already exists/i.test(message);
}

function toJsonable(value: unknown): unknown {
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(toJsonable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonable(v)]));
  }
  return value;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "Arch node did not answer in time";
    return err.message;
  }
  return String(err);
}

/**
 * `send_transaction` with a timeout, classified so the caller can tell a
 * refusal from a reply it never got.
 */
export async function broadcastArchTransaction(params: {
  nodeUrl: string;
  tx: RuntimeTransaction;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ArchBroadcastOutcome> {
  const fetchImpl = params.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(params.nodeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "wallet-hub",
        method: "send_transaction",
        params: toJsonable(params.tx)
      }),
      signal: AbortSignal.timeout(params.timeoutMs ?? ARCH_BROADCAST_TIMEOUT_MS)
    });
  } catch (err) {
    return { kind: "unknown", message: errorMessage(err) };
  }

  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    return { kind: "unknown", message: errorMessage(err) };
  }

  if (!res.ok) {
    const detail = text ? `: ${text.slice(0, 240)}` : "";
    // A 4xx from the node or its gateway means the request was turned
    // away; a 5xx or 408 can come after the node already took it.
    if (res.status >= 400 && res.status < 500 && res.status !== 408) {
      return { kind: "rejected", message: `Arch node HTTP ${res.status}${detail}`, httpStatus: res.status };
    }
    return { kind: "unknown", message: `Arch node HTTP ${res.status}${detail}` };
  }

  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return { kind: "unknown", message: "Arch node returned an unreadable reply" };
  }

  if (body && typeof body === "object" && body.error) {
    const code = typeof body.error.code === "number" ? body.error.code : undefined;
    const message = String(body.error.message ?? "Arch node rejected the transaction");
    if (isAmbiguousRpcError(code, message)) return { kind: "unknown", message };
    return { kind: "rejected", message, ...(code !== undefined ? { code } : {}) };
  }

  const result = body?.result;
  if (typeof result === "string" && result.length > 0) return { kind: "accepted", txidHex: result };
  return { kind: "unknown", message: "Arch node reply had no txid" };
}
