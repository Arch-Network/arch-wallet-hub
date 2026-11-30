import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import {
  INDEXER_NEGATIVE_CACHE_TTL_MS,
  registerIndexerRoutes,
} from "../indexer.js";
import { registerObservability } from "../../plugins/observability.js";
import { setIndexerClient, setNetworkIndexerClient } from "../../indexer/store.js";
import { IndexerHttpError, type IndexerClient } from "../../indexer/client.js";

function upstreamError(status: number, what: string): IndexerHttpError {
  return new IndexerHttpError(
    `Indexer error ${status} Error (https://indexer.test/${what}): upstream failure`,
    status,
  );
}

async function buildApp(indexer: Partial<IndexerClient>) {
  const client = indexer as IndexerClient;
  setIndexerClient(client);
  setNetworkIndexerClient("testnet", client);
  setNetworkIndexerClient("mainnet", client);

  const logged: Array<Record<string, unknown>> = [];
  const app = Fastify({
    logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
  });
  await app.register(sensible);
  await app.register(registerObservability);
  await app.register(registerIndexerRoutes, { prefix: "/v1" });
  await app.ready();
  const completed = () => logged.filter((l) => l.msg === "request.completed");
  return { app, completed };
}

describe("indexer proxy negative cache on upstream 5xx", () => {
  let app: Awaited<ReturnType<typeof buildApp>>["app"] | undefined;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000_000);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.useRealTimers();
  });

  it("caches upstream 500 on /btc/address/:address/runes, returns 502 with Retry-After, and retries after TTL", async () => {
    const getBtcAddressRunes = vi
      .fn()
      .mockRejectedValueOnce(upstreamError(500, "runes"))
      .mockResolvedValueOnce({ address: "bc1pfail", balances: [] });

    const built = await buildApp({ getBtcAddressRunes });
    app = built.app;

    const first = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pfail/runes",
    });
    expect(first.statusCode).toBe(502);
    expect(Number(first.headers["retry-after"])).toBe(
      Math.ceil(INDEXER_NEGATIVE_CACHE_TTL_MS / 1000),
    );
    expect(getBtcAddressRunes).toHaveBeenCalledTimes(1);

    // 10 seconds later: served from negative cache without hitting upstream.
    vi.setSystemTime(10_000_000 + 10_000);
    const second = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pfail/runes",
    });
    expect(second.statusCode).toBe(502);
    expect(Number(second.headers["retry-after"])).toBe(
      Math.ceil((INDEXER_NEGATIVE_CACHE_TTL_MS - 10_000) / 1000),
    );
    expect(getBtcAddressRunes).toHaveBeenCalledTimes(1);
    expect(built.completed()[1]).toMatchObject({ statusCode: 502, upstreamStatus: 500 });

    // After TTL expires: calls upstream again and returns 200.
    vi.setSystemTime(10_000_000 + INDEXER_NEGATIVE_CACHE_TTL_MS);
    const third = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pfail/runes",
    });
    expect(third.statusCode).toBe(200);
    expect(third.json()).toEqual({ address: "bc1pfail", balances: [] });
    expect(getBtcAddressRunes).toHaveBeenCalledTimes(2);
  });

  it("caches upstream 500 on /btc/address/:address/inscriptions per address and cursor", async () => {
    const getBtcAddressInscriptions = vi
      .fn()
      .mockRejectedValueOnce(upstreamError(503, "inscriptions"))
      .mockResolvedValue({ inscriptions: [] });

    const built = await buildApp({ getBtcAddressInscriptions });
    app = built.app;

    const r1 = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pins/inscriptions",
    });
    expect(r1.statusCode).toBe(502);
    expect(Number(r1.headers["retry-after"])).toBeGreaterThan(0);

    // Same address hits negative cache.
    const r2 = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pins/inscriptions",
    });
    expect(r2.statusCode).toBe(502);
    expect(getBtcAddressInscriptions).toHaveBeenCalledTimes(1);

    // Different address is NOT blocked by bc1pins's negative cache entry.
    const other = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pother/inscriptions",
    });
    expect(other.statusCode).toBe(200);
    expect(getBtcAddressInscriptions).toHaveBeenCalledTimes(2);
  });

  it("caches upstream 500 on POST /v1/indexer/arch/rpc per method+params", async () => {
    const archRpc = vi
      .fn()
      .mockRejectedValueOnce(upstreamError(500, "rpc"))
      .mockResolvedValue({ lamports: 100 });

    const built = await buildApp({ archRpc });
    app = built.app;

    const first = await app.inject({
      method: "POST",
      url: "/v1/indexer/arch/rpc",
      payload: { method: "read_account_info", params: ["acct-bad"] },
    });
    expect(first.statusCode).toBe(502);
    expect(Number(first.headers["retry-after"])).toBeGreaterThan(0);

    // Repeat for same method + params hits negative cache.
    const second = await app.inject({
      method: "POST",
      url: "/v1/indexer/arch/rpc",
      payload: { method: "read_account_info", params: ["acct-bad"] },
    });
    expect(second.statusCode).toBe(502);
    expect(archRpc).toHaveBeenCalledTimes(1);

    // Different params are not blocked.
    const other = await app.inject({
      method: "POST",
      url: "/v1/indexer/arch/rpc",
      payload: { method: "read_account_info", params: ["acct-good"] },
    });
    expect(other.statusCode).toBe(200);
    expect(archRpc).toHaveBeenCalledTimes(2);
  });

  it("isolates negative cache entries across networks and routes", async () => {
    const getBtcAddressRunes = vi
      .fn()
      .mockRejectedValueOnce(upstreamError(500, "runes"))
      .mockResolvedValue({ balances: [] });
    const getBtcAddressInscriptions = vi.fn().mockResolvedValue({ inscriptions: [] });

    const built = await buildApp({ getBtcAddressRunes, getBtcAddressInscriptions });
    app = built.app;

    const fail = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1psame/runes",
      headers: { "x-network": "mainnet" },
    });
    expect(fail.statusCode).toBe(502);

    // Same address on inscriptions route is unaffected.
    const ins = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1psame/inscriptions",
      headers: { "x-network": "mainnet" },
    });
    expect(ins.statusCode).toBe(200);

    // Same address on testnet runes is unaffected.
    const testnet = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1psame/runes",
      headers: { "x-network": "testnet" },
    });
    expect(testnet.statusCode).toBe(200);
  });

  it("does not negative-cache upstream 404, 429, or timeouts", async () => {
    const getBtcAddressRunes = vi
      .fn()
      .mockRejectedValueOnce(upstreamError(404, "runes"))
      .mockRejectedValueOnce(upstreamError(429, "runes"))
      .mockRejectedValueOnce(new Error("Indexer request timeout after 30000ms"))
      .mockResolvedValueOnce({ balances: [] });

    const built = await buildApp({ getBtcAddressRunes });
    app = built.app;

    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: "GET",
        url: "/v1/indexer/btc/address/bc1pnon5xx/runes",
      });
      expect(res.statusCode).toBe(502);
      expect(res.headers["retry-after"]).toBeUndefined();
    }
    const ok = await app.inject({
      method: "GET",
      url: "/v1/indexer/btc/address/bc1pnon5xx/runes",
    });
    expect(ok.statusCode).toBe(200);
    expect(getBtcAddressRunes).toHaveBeenCalledTimes(4);
  });
});
