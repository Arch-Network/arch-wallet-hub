/**
 * Indexer proxy routes.
 *
 * Why this exists:
 *   The chrome extension used to ship the privileged Indexer API key
 *   in its bundle. Every leaked-bundle copy shared the same quota and
 *   the wallet got rate-limited in the wild. Removing the hardcoded
 *   key + shipping no-key bundles made first-touch reads break.
 *
 *   We solve both by mounting the existing server-side `IndexerClient`
 *   as HTTP routes under `/v1/indexer/*`. The privileged Indexer key
 *   stays inside the Hub process. The extension authenticates as an
 *   *app* (the existing per-app `x-api-key`) and the Hub forwards to
 *   the upstream Indexer with the privileged key.
 *
 * Auth model (MetaMask/Infura precedent):
 *   - `requireAppAuth` global hook gates every route here (any
 *     non-public `/v1/...` route requires a valid app key).
 *   - Public-data reads only -- no per-user session needed. This is
 *     critical: the Dashboard loads before any onboarding, so the
 *     read path must work for users who haven't yet linked a Turnkey
 *     resource.
 *   - For attribution + per-install rate-limiting, the wallet sends
 *     `x-arch-install-id` (already stored in `chrome.storage.local`).
 *     These routes count against the `indexer` (or `send`) group in
 *     plugins/rateLimit.ts.
 *
 * Network selection:
 *   `x-network` header (`testnet` | `mainnet`) -- same convention as
 *   the existing `indexerForRequest` helper used by other routes.
 *
 * Shape:
 *   Routes are *typed*, not a generic pass-through. We mirror every
 *   method on `IndexerClient` 1:1 so we can:
 *     - Validate path / query / body via TypeBox up-front (block
 *       SSRF-via-malformed-path attempts before they reach the
 *       upstream Indexer).
 *     - Add per-method audit logging and rate-limit overrides
 *       without conditional dispatch.
 *     - Evolve our wire contract independently of the upstream
 *       Indexer's wire shape (we can renumber, rename, version).
 *
 * Mutating endpoints (faucet + broadcast) are wired in a follow-on
 * commit so they pick up the HMAC audit chain from PR #15.
 */

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { ErrorResponse } from "../errors/response.js";
import { createHash } from "node:crypto";
import { indexerForRequest, requestNetwork } from "../indexer/forRequest.js";
import { timeoutCodeOf } from "../errors/timeout.js";
import { IndexerHttpError, type IndexerClient } from "../indexer/client.js";
import { isAllowedArchRpcMethod } from "../indexer/archRpcAllowlist.js";
import {
  InscriptionContentTooLargeError,
  MAX_INSCRIPTION_CONTENT_BYTES,
} from "../indexer/inscriptionContentCap.js";
import { createCoalescingCache } from "../indexer/coalescingCache.js";
import {
  createNegativeCache,
  rpcParamsHash,
  type NegativeCache,
} from "../indexer/negativeCache.js";
import { auditEvent } from "../audit/audit.js";
import { getDbPool } from "../db/pool.js";
import { withDbTransaction } from "../db/tx.js";
import { setDefaultRateLimitGroup } from "../plugins/rateLimit.js";

/**
 * Audit a state-mutating proxy call.
 *
 * Best-effort: if the audit insert throws (DB blip), we log the
 * failure and swallow. Reasoning -- the upstream Indexer has
 * already broadcast the tx / issued the airdrop; rolling back the
 * caller's response to ROLLBACK the audit would leave the user
 * with a "failed" response for an action that already happened.
 * That's a worse outcome than a chain gap; the gap is detectable
 * by the verifier and explainable from server logs.
 *
 * Once PR #15 (HMAC audit chain) merges, this function continues
 * to work unchanged: the chain wiring lives inside auditEvent /
 * insertAuditLog, so call sites stay clean.
 *
 * payloadJson contracts:
 *   - Faucet: { address, network }
 *   - Broadcast: { rawTxHash, network, txid? }   -- NEVER the full
 *     rawTxHex; that would log transaction details (recipient,
 *     amount) into the audit log. We log the sha256 hash so the
 *     verifier can correlate the audit row to a specific broadcast
 *     attempt without exposing wallet activity.
 */
async function auditMutatingCall(
  server: import("fastify").FastifyInstance,
  request: FastifyRequest,
  params: {
    eventType: string;
    entityType: string;
    entityId: string | null;
    payloadJson: Record<string, unknown>;
    outcome: "succeeded" | "failed";
  },
): Promise<void> {
  try {
    const appId = request.app?.appId;
    if (!appId) return;
    const db = getDbPool();
    await withDbTransaction(db, (client) =>
      auditEvent({
        client,
        appId,
        requestId: request.id ? String(request.id) : null,
        userId: null, // proxy reads are app-scoped, not user-scoped
        eventType: params.eventType,
        entityType: params.entityType,
        entityId: params.entityId,
        turnkeyActivityId: null,
        turnkeyRequestId: null,
        payloadJson: params.payloadJson,
        outcome: params.outcome,
      }),
    );
  } catch (err: any) {
    server.log.error(
      { err: err?.message, eventType: params.eventType },
      "indexer proxy audit insert failed",
    );
  }
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Pull the per-request indexer client or short-circuit with a 501. */
function indexerOr501(
  request: FastifyRequest,
  reply: FastifyReply,
): IndexerClient | null {
  return indexerForRequest(request, reply);
}

/**
 * Put the indexer's status on the request, for its `request.completed`
 * line (plugins/observability.ts). Call it wherever an indexer failure
 * is answered with a 502: the 502 alarm leaves out an upstream 404,
 * which is an account or transaction the indexer has not seen.
 */
function noteUpstreamFailure(request: FastifyRequest, err: unknown): void {
  if (err instanceof IndexerHttpError) request.upstreamStatus = err.status;
}

/**
 * Wrap an `IndexerClient` call: forwards the result as-is when it
 * resolves, maps upstream errors to a stable 502 envelope so the
 * wallet's client adapter has one error shape to reason about.
 *
 * We intentionally do NOT echo the upstream's verbatim status code.
 * A 429 from the upstream indexer is OUR problem (we hold the
 * privileged key); surfacing it as 429 to the wallet would falsely
 * suggest the wallet itself is being throttled and trigger its own
 * backoff. Surfacing as 502 says "upstream had a problem, not you,
 * keep going at your normal pace" -- the wallet-side client treats
 * 502 as transient.
 */
export const INDEXER_NEGATIVE_CACHE_TTL_MS = 45_000;
const INDEXER_NEGATIVE_CACHE_MAX_ENTRIES = 2_000;

async function forward<T>(
  reply: FastifyReply,
  op: () => Promise<T>,
  negativeCache?: { cache: NegativeCache; key: string },
): Promise<T | undefined> {
  if (negativeCache) {
    const hit = negativeCache.cache.get(negativeCache.key);
    if (hit) {
      reply.request.upstreamStatus = hit.upstreamStatus;
      reply
        .code(502)
        .header("retry-after", String(hit.retryAfterSeconds))
        .send({ statusCode: 502, error: "BadGateway", message: hit.message });
      return undefined;
    }
  }
  try {
    return await op();
  } catch (err: any) {
    noteUpstreamFailure(reply.request, err);
    const message = err?.message ? String(err.message) : "Indexer proxy failed";
    if (
      negativeCache &&
      err instanceof IndexerHttpError &&
      err.status >= 500 &&
      err.status < 600
    ) {
      const retryAfterSeconds = negativeCache.cache.set(negativeCache.key, {
        upstreamStatus: err.status,
        message,
      });
      reply.header("retry-after", String(retryAfterSeconds));
    }
    reply
      .code(502)
      .send({ statusCode: 502, error: "BadGateway", message, ...timeoutCodeOf(err) });
    return undefined;
  }
}

const AddressParam = Type.Object({ address: Type.String({ minLength: 1 }) });
const TxidParam = Type.Object({ txid: Type.String({ minLength: 1 }) });
const MintParam = Type.Object({ mint: Type.String({ minLength: 1 }) });

const TransactionsQuery = Type.Object({
  address: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  cursor: Type.Optional(Type.String()),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  confirmed_after: Type.Optional(Type.String()),
  confirmed_before: Type.Optional(Type.String()),
  include_total: Type.Optional(Type.Boolean()),
});

const AccountTransactionsQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  page: Type.Optional(Type.Integer({ minimum: 1 })),
});

const TokensQuery = Type.Object({
  q: Type.Optional(Type.String()),
  sort: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
});

const SearchQuery = Type.Object({ q: Type.String({ minLength: 1 }) });

const BtcTxsQuery = Type.Object({
  after_txid: Type.Optional(Type.String()),
});

const FaucetBody = Type.Object({
  address: Type.String({ minLength: 1 }),
});

const BroadcastBody = Type.Object({
  rawTxHex: Type.String({
    minLength: 2,
    maxLength: 256 * 1024,
    pattern: "^[0-9a-fA-F]+$",
  }),
});

const BroadcastResponse = Type.Object({ txid: Type.String() });

const BlockHashParam = Type.Object({
  hash: Type.String({
    minLength: 64,
    maxLength: 64,
    pattern: "^[0-9a-fA-F]{64}$",
  }),
});

// Height is a uint32 in Bitcoin (last block ~2026 is ~870_000; cap
// at 2^31 to leave room and reject obvious garbage early).
const BlockHeightParam = Type.Object({
  height: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
});

// JSON-RPC compat body. We accept `method` + `params` only; the
// envelope (`jsonrpc`, `id`) is constructed server-side. Method
// names are length-bounded here; the handler then enforces the
// read-only allowlist (issue #45) before any upstream call so the
// privileged Indexer key cannot be used for arbitrary RPC.
const ArchRpcBody = Type.Object({
  method: Type.String({ minLength: 1, maxLength: 128 }),
  params: Type.Unknown(),
});

export const registerIndexerRoutes: FastifyPluginAsync = async (server) => {
  setDefaultRateLimitGroup(server, "indexer");

  const accountTokensCache = createCoalescingCache<unknown>({ ttlMs: 2_500, maxEntries: 1_000 });
  const upstreamErrorCache = createNegativeCache({
    ttlMs: INDEXER_NEGATIVE_CACHE_TTL_MS,
    maxEntries: INDEXER_NEGATIVE_CACHE_MAX_ENTRIES,
  });

  // ── Arch Accounts ──────────────────────────────────────────────
  server.get(
    "/indexer/arch/accounts/:address",
    {
      schema: {
        summary: "Get Arch account summary (proxied)",
        tags: ["indexer"],
        params: AddressParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const result = await forward(reply, () =>
        indexer.getAccountSummary(address),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/accounts/:address/tokens",
    {
      schema: {
        summary: "Get Arch account tokens (proxied)",
        tags: ["indexer"],
        params: AddressParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      // Keyed on the upstream request, which takes no query string, so
      // junk query params can't bypass the cache.
      const upstream = `${requestNetwork(request)}:/accounts/${encodeURIComponent(address)}/tokens`;
      const result = await forward(reply, () =>
        accountTokensCache(upstream, () => indexer.getAccountTokens(address)),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/accounts/:address/transactions",
    {
      schema: {
        summary: "Get Arch account transactions (proxied)",
        tags: ["indexer"],
        params: AddressParam,
        querystring: AccountTransactionsQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const { limit, page } = request.query as {
        limit?: number;
        page?: number;
      };
      const result = await forward(reply, () =>
        indexer.getAccountTransactions(address, limit, page),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // Richer v2 transactions endpoint -- returns chip labels,
  // programs, fee_payer, etc. The wallet History tab prefers
  // this over the legacy /transactions response.
  server.get(
    "/indexer/arch/accounts/:address/transactions/v2",
    {
      schema: {
        summary: "Get Arch account transactions v2 (proxied)",
        tags: ["indexer"],
        params: AddressParam,
        querystring: AccountTransactionsQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const { limit, page } = request.query as {
        limit?: number;
        page?: number;
      };
      const result = await forward(reply, () =>
        indexer.getAccountTransactionsV2(address, limit, page),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Arch Transactions ──────────────────────────────────────────
  server.get(
    "/indexer/arch/transactions",
    {
      schema: {
        summary: "List Arch transactions (proxied)",
        tags: ["indexer"],
        querystring: TransactionsQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const q = request.query as Record<string, unknown>;
      const result = await forward(reply, () =>
        indexer.getTransactions({
          address: q.address as string | undefined,
          limit: q.limit as number | undefined,
          cursor: q.cursor as string | undefined,
          offset: q.offset as number | undefined,
          confirmed_after: q.confirmed_after as string | undefined,
          confirmed_before: q.confirmed_before as string | undefined,
          include_total: q.include_total as boolean | undefined,
        }),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/transactions/:txid",
    {
      schema: {
        summary: "Get Arch transaction detail (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getTransactionDetail(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/transactions/:txid/execution",
    {
      schema: {
        summary: "Get Arch transaction execution (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getTransactionExecution(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // Flat list of top-level instructions on a transaction. The
  // wallet's swap inspector uses this when the instruction tree
  // doesn't decode an inner Token: Transfer but the top-level
  // call witnesses the action.
  server.get(
    "/indexer/arch/transactions/:txid/instructions",
    {
      schema: {
        summary: "Get Arch transaction instructions (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getTransactionInstructions(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // Full instruction tree with CPI children. Primary signal source
  // for AMM/router swap detection (the actual Token: Transfer
  // typically lives inside a custom program's top-level call).
  server.get(
    "/indexer/arch/transactions/:txid/tree",
    {
      schema: {
        summary: "Get Arch transaction instruction tree (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getTransactionTree(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Tokens ─────────────────────────────────────────────────────
  // /leaderboard is registered BEFORE /:mint so Fastify's routing
  // trie matches the static segment first.
  server.get(
    "/indexer/arch/tokens/leaderboard",
    {
      schema: {
        summary: "Token leaderboard (proxied)",
        tags: ["indexer"],
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const result = await forward(reply, () => indexer.getTokenLeaderboard());
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/tokens",
    {
      schema: {
        summary: "List tokens (proxied)",
        tags: ["indexer"],
        querystring: TokensQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { q, sort, limit } = request.query as {
        q?: string;
        sort?: string;
        limit?: number;
      };
      const result = await forward(reply, () =>
        indexer.getTokens({ q, sort, limit }),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/arch/tokens/:mint",
    {
      schema: {
        summary: "Get token detail (proxied)",
        tags: ["indexer"],
        params: MintParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { mint } = request.params as { mint: string };
      const result = await forward(reply, () => indexer.getTokenDetail(mint));
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Network ────────────────────────────────────────────────────
  server.get(
    "/indexer/arch/network/stats",
    {
      schema: {
        summary: "Arch network stats (proxied)",
        tags: ["indexer"],
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const result = await forward(reply, () => indexer.getNetworkStats());
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Search ─────────────────────────────────────────────────────
  server.get(
    "/indexer/arch/search",
    {
      schema: {
        summary: "Indexer search (proxied)",
        tags: ["indexer"],
        querystring: SearchQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { q } = request.query as { q: string };
      const result = await forward(reply, () => indexer.search(q));
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Faucet (mutating; audited) ─────────────────────────────────
  server.post(
    "/indexer/arch/faucet/airdrop",
    {
      schema: {
        summary: "Request testnet airdrop (proxied)",
        tags: ["indexer"],
        body: FaucetBody,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.body as { address: string };
      const network = requestNetwork(request);
      try {
        const result = await indexer.requestFaucetAirdrop(address);
        await auditMutatingCall(server, request, {
          eventType: "indexer_faucet_airdrop",
          entityType: "arch_account",
          entityId: address,
          payloadJson: { address, network },
          outcome: "succeeded",
        });
        reply.send(result);
      } catch (err: any) {
        await auditMutatingCall(server, request, {
          eventType: "indexer_faucet_airdrop",
          entityType: "arch_account",
          entityId: address,
          payloadJson: { address, network, error: err?.message ?? String(err) },
          outcome: "failed",
        });
        noteUpstreamFailure(request, err);
        reply.code(502).send({
          statusCode: 502,
          error: "BadGateway",
          message: err?.message ?? "Faucet airdrop failed",
          ...timeoutCodeOf(err),
        });
      }
    },
  );

  // ── Bitcoin (reads) ────────────────────────────────────────────
  server.get(
    "/indexer/btc/address/:address",
    {
      schema: {
        summary: "BTC address summary (proxied)",
        tags: ["indexer"],
        params: AddressParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const result = await forward(reply, () =>
        indexer.getBtcAddressSummary(address),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/address/:address/utxo",
    {
      config: { rateLimitGroup: "send" },
      schema: {
        summary: "BTC address UTXOs (proxied)",
        tags: ["indexer"],
        params: AddressParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const result = await forward(reply, () =>
        indexer.getBtcAddressUtxos(address),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/address/:address/runes",
    {
      schema: {
        summary: "BTC address aggregated rune balances (proxied)",
        tags: ["indexer"],
        params: AddressParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const cacheKey = `${requestNetwork(request)}:/btc/address/${address}/runes`;
      const result = await forward(
        reply,
        () => indexer.getBtcAddressRunes(address),
        { cache: upstreamErrorCache, key: cacheKey },
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/address/:address/inscriptions",
    {
      schema: {
        summary: "BTC address inscriptions (paginated, proxied)",
        tags: ["indexer"],
        params: AddressParam,
        querystring: Type.Object({
          cursor: Type.Optional(Type.String({ maxLength: 256 })),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const { cursor } = request.query as { cursor?: string };
      const cacheKey = `${requestNetwork(request)}:/btc/address/${address}/inscriptions${cursor ? `?cursor=${cursor}` : ""}`;
      const result = await forward(
        reply,
        () => indexer.getBtcAddressInscriptions(address, cursor),
        { cache: upstreamErrorCache, key: cacheKey },
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/address/:address/rune-transactions",
    {
      schema: {
        summary: "BTC address rune transfer history (paginated, proxied)",
        tags: ["indexer"],
        params: AddressParam,
        querystring: Type.Object({
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
          cursor: Type.Optional(Type.String({ maxLength: 256 })),
          rune_id: Type.Optional(Type.String({ maxLength: 64 })),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const query = request.query as { limit?: number; cursor?: string; rune_id?: string };
      const result = await forward(reply, () =>
        indexer.getBtcAddressRuneTransactions(address, query),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/runes/:rune",
    {
      schema: {
        summary: "Rune metadata by rune id or spaced name (proxied)",
        tags: ["indexer"],
        params: Type.Object({
          rune: Type.String({ minLength: 1, maxLength: 256 }),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { rune } = request.params as { rune: string };
      const result = await forward(reply, () => indexer.getBtcRune(rune));
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/output/:outpoint",
    {
      schema: {
        summary: "Bitcoin output detail by outpoint (proxied)",
        tags: ["indexer"],
        // Outpoints are `<txid>:<vout>`. Validating only the shape; the
        // upstream will 404 on a bogus value.
        params: Type.Object({
          outpoint: Type.String({ minLength: 66, maxLength: 80, pattern: "^[0-9a-fA-F]{64}:[0-9]+$" }),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { outpoint } = request.params as { outpoint: string };
      const result = await forward(reply, () => indexer.getBtcOutput(outpoint));
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/inscriptions/:id",
    {
      schema: {
        summary: "Inscription metadata (proxied)",
        tags: ["indexer"],
        // Inscription IDs are `<txid>i<vout-index>`, e.g.
        // `89e3658deb98...37bi0`. Validating only the shape; the
        // upstream will 404 on a bogus value.
        params: Type.Object({
          id: Type.String({ minLength: 65, maxLength: 80, pattern: "^[0-9a-fA-F]{64}i[0-9]+$" }),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { id } = request.params as { id: string };
      const result = await forward(reply, () =>
        indexer.getBtcInscription(id),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/inscriptions/:id/content",
    {
      schema: {
        summary: "Inscription raw content (binary, proxied with cache + content-type)",
        tags: ["indexer"],
        params: Type.Object({
          id: Type.String({ minLength: 65, maxLength: 80, pattern: "^[0-9a-fA-F]{64}i[0-9]+$" }),
        }),
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { id } = request.params as { id: string };
      try {
        const r = await indexer.getBtcInscriptionContent(id);
        // Belt-and-suspenders: client already caps; refuse to send
        // anything over the Hub limit even if a future client path
        // forgets (issue #45).
        if (r.body.byteLength > MAX_INSCRIPTION_CONTENT_BYTES) {
          return reply.code(413).send({
            statusCode: 413,
            error: "PayloadTooLarge",
            message: `Inscription content exceeds Hub size cap (${r.body.byteLength} > ${MAX_INSCRIPTION_CONTENT_BYTES} bytes)`,
          });
        }
        // Forward the upstream's content-type so the browser knows
        // how to decode the body. Default `application/octet-stream`
        // is the safe fallback if upstream omits the header.
        reply.header("content-type", r.contentType);
        // ord ships `cache-control: public, max-age=31536000, immutable`
        // which is exactly what we want -- inscription content is
        // content-addressed by ID and never mutates. Replay it.
        if (r.cacheControl) reply.header("cache-control", r.cacheControl);
        // Defense in depth: forbid browser MIME-sniffing. Some
        // inscriptions are HTML/SVG with script payloads; without
        // this header, an `<img src>` pointing here could be
        // re-typed by the browser into something executable.
        reply.header("x-content-type-options", "nosniff");
        if (r.contentLength !== undefined) {
          reply.header("content-length", String(r.contentLength));
        }
        return reply.send(Buffer.from(r.body));
      } catch (err: any) {
        if (err instanceof InscriptionContentTooLargeError) {
          return reply.code(413).send({
            statusCode: 413,
            error: "PayloadTooLarge",
            message: err.message,
          });
        }
        noteUpstreamFailure(request, err);
        const message = err?.message ? String(err.message) : "Inscription proxy failed";
        return reply
          .code(502)
          .send({ statusCode: 502, error: "BadGateway", message, ...timeoutCodeOf(err) });
      }
    },
  );

  server.get(
    "/indexer/btc/address/:address/txs",
    {
      schema: {
        summary: "BTC address transactions (proxied)",
        tags: ["indexer"],
        params: AddressParam,
        querystring: BtcTxsQuery,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { address } = request.params as { address: string };
      const { after_txid } = request.query as { after_txid?: string };
      const result = await forward(reply, () =>
        indexer.getBtcAddressTxs(address, after_txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/tx/:txid",
    {
      schema: {
        summary: "BTC transaction detail (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getBtcTransaction(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/tx/:txid/status",
    {
      schema: {
        summary: "BTC transaction status (proxied)",
        tags: ["indexer"],
        params: TxidParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { txid } = request.params as { txid: string };
      const result = await forward(reply, () =>
        indexer.getBtcTransactionStatus(txid),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/fee-estimates",
    {
      config: { rateLimitGroup: "send" },
      schema: {
        summary: "BTC fee estimates (proxied)",
        tags: ["indexer"],
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const result = await forward(reply, () => indexer.getBtcFeeEstimates());
      if (result !== undefined) reply.send(result);
    },
  );

  server.get(
    "/indexer/btc/tip",
    {
      schema: {
        summary: "BTC chain tip (proxied)",
        tags: ["indexer"],
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const result = await forward(reply, () => indexer.getBtcChainTip());
      if (result !== undefined) reply.send(result);
    },
  );

  // Block header lookup by hash. Used by the wallet to resolve
  // confirmation timestamps without a second round-trip to a
  // public BTC API.
  server.get(
    "/indexer/btc/block/:hash",
    {
      schema: {
        summary: "BTC block detail (proxied)",
        tags: ["indexer"],
        params: BlockHashParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { hash } = request.params as { hash: string };
      const result = await forward(reply, () => indexer.getBtcBlock(hash));
      if (result !== undefined) reply.send(result);
    },
  );

  // Block hash lookup by height. Companion to /block/:hash:
  // wallet pulls (height -> hash -> header.time) to label
  // confirmed BTC txns with a wall-clock timestamp.
  server.get(
    "/indexer/btc/block-height/:height",
    {
      schema: {
        summary: "BTC block hash at height (proxied)",
        tags: ["indexer"],
        params: BlockHeightParam,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { height } = request.params as { height: number };
      const result = await forward(reply, () =>
        indexer.getBtcBlockHashAtHeight(height),
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Arch JSON-RPC compat ───────────────────────────────────────
  // Forwards `{ method, params }` to the upstream indexer's `/rpc`
  // endpoint. Server-side wraps in the JSON-RPC envelope and
  // unwraps `.result` -- the wallet sees a plain result on success
  // or a thrown error on JSON-RPC `.error`, just like every other
  // method.
  //
  // Why POST: matches the upstream's verb. Also lets us reject
  // oversized `params` bodies via Fastify's bodyLimit instead of
  // long-URL games on GET.
  //
  // Allowlist (issue #45): only read-only methods in
  // `ALLOWED_ARCH_RPC_METHODS` are forwarded. Mutating RPC must
  // not ride the privileged Indexer key through this proxy.
  //
  // Not audited: this is a read path for things like
  // `read_account_info` -- the audit chain is reserved for
  // mutating calls (faucet, broadcast).
  server.post(
    "/indexer/arch/rpc",
    {
      schema: {
        summary: "Arch JSON-RPC compat (proxied, read-only allowlist)",
        tags: ["indexer"],
        body: ArchRpcBody,
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { method, params } = request.body as {
        method: string;
        params: unknown;
      };
      if (!isAllowedArchRpcMethod(method)) {
        return reply.forbidden(`RPC method not allowed: ${method}`);
      }
      const cacheKey = `${requestNetwork(request)}:/arch/rpc:${method}:${rpcParamsHash(params)}`;
      const result = await forward(
        reply,
        () => indexer.archRpc(method, params),
        { cache: upstreamErrorCache, key: cacheKey },
      );
      if (result !== undefined) reply.send(result);
    },
  );

  // ── Bitcoin (broadcast; audited) ───────────────────────────────
  server.post(
    "/indexer/btc/tx",
    {
      config: { rateLimitGroup: "send" },
      schema: {
        summary: "Broadcast BTC raw transaction (proxied)",
        tags: ["indexer"],
        body: BroadcastBody,
        response: { 200: BroadcastResponse, 502: ErrorResponse },
      },
    },
    async (request, reply) => {
      const indexer = indexerOr501(request, reply);
      if (!indexer) return;
      const { rawTxHex } = request.body as { rawTxHex: string };
      const network = requestNetwork(request);
      const rawTxHash = sha256Hex(rawTxHex);
      try {
        const txidRaw = await indexer.broadcastBtcTransaction(rawTxHex);
        const txid = String(txidRaw).trim();
        await auditMutatingCall(server, request, {
          eventType: "indexer_btc_broadcast",
          entityType: "btc_tx",
          entityId: txid || null,
          payloadJson: { rawTxHash, network, txid },
          outcome: "succeeded",
        });
        reply.send({ txid });
      } catch (err: any) {
        await auditMutatingCall(server, request, {
          eventType: "indexer_btc_broadcast",
          entityType: "btc_tx",
          entityId: null,
          payloadJson: {
            rawTxHash,
            network,
            error: err?.message ?? String(err),
          },
          outcome: "failed",
        });
        noteUpstreamFailure(request, err);
        reply.code(502).send({
          statusCode: 502,
          error: "BadGateway",
          message: err?.message ?? "BTC broadcast failed",
          ...timeoutCodeOf(err),
        });
      }
    },
  );
};
