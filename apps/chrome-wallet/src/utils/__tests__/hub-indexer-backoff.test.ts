import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArchHubIndexerClient } from "../hub-indexer";
import { HubIndexerError } from "../hub-error";
import {
  INDEXER_ROUTE_BASE_BACKOFF_MS,
  INDEXER_ROUTE_COOLDOWN_MS,
  INDEXER_ROUTE_JITTER_RATIO,
  INDEXER_ROUTE_MAX_RETRIES,
  computeRouteBackoffMs,
  createRouteBackoffTracker,
  hubIndexerRouteBackoff,
} from "../hub-indexer-backoff";

describe("computeRouteBackoffMs", () => {
  it("grows exponentially with jitter and respects Retry-After", () => {
    const noJitter = () => 0;
    const maxJitter = () => 1;

    expect(computeRouteBackoffMs(1, null, noJitter)).toBe(INDEXER_ROUTE_BASE_BACKOFF_MS);
    expect(computeRouteBackoffMs(2, null, noJitter)).toBe(INDEXER_ROUTE_BASE_BACKOFF_MS * 2);
    expect(computeRouteBackoffMs(3, null, noJitter)).toBe(INDEXER_ROUTE_BASE_BACKOFF_MS * 4);

    // Max jitter adds 25%
    expect(computeRouteBackoffMs(1, null, maxJitter)).toBe(
      Math.round(INDEXER_ROUTE_BASE_BACKOFF_MS * (1 + INDEXER_ROUTE_JITTER_RATIO)),
    );

    // Retry-After larger than exponential delay wins (plus jitter)
    expect(computeRouteBackoffMs(1, 45_000, noJitter)).toBe(45_000);
    expect(computeRouteBackoffMs(1, 45_000, maxJitter)).toBe(
      Math.round(45_000 * (1 + INDEXER_ROUTE_JITTER_RATIO)),
    );
  });
});

describe("createRouteBackoffTracker", () => {
  it("backs off exponentially with jitter, then cools down after 3 retries (4 total attempts)", () => {
    let now = 100_000;
    const halfJitter = () => 0.5; // +12.5% jitter
    const tracker = createRouteBackoffTracker();
    const key = "GET:/btc/address/bc1pbad/runes";

    // Attempt 1 (initial) -> fails 502
    tracker.assertAllowed(key, now);
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502 #1" },
      now,
      halfJitter,
    );

    // Immediate retry is blocked locally during backoff
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);

    // Advance past retry 1 backoff (5_000 * 1.125 = 5_625ms)
    now += 5_624;
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
    now += 1;
    tracker.assertAllowed(key, now); // Attempt 2 (retry #1)
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502 #2" },
      now,
      halfJitter,
    );

    // Retry 2 backoff: 10_000 * 1.125 = 11_250ms
    now += 11_249;
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
    now += 1;
    tracker.assertAllowed(key, now); // Attempt 3 (retry #2)
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502 #3" },
      now,
      halfJitter,
    );

    // Retry 3 backoff: 20_000 * 1.125 = 22_500ms
    now += 22_499;
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
    now += 1;
    tracker.assertAllowed(key, now); // Attempt 4 (retry #3 = max retries)
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502 #4" },
      now,
      halfJitter,
    );

    // Retry cap reached: one call per cooldown until the route recovers.
    for (let probe = 0; probe < 2; probe++) {
      now += INDEXER_ROUTE_COOLDOWN_MS - 1;
      expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
      now += 1;
      tracker.assertAllowed(key, now);
      tracker.recordFailure(
        key,
        { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502 again" },
        now,
        halfJitter,
      );
    }

    now += INDEXER_ROUTE_COOLDOWN_MS;
    tracker.recordSuccess(key);
    expect(tracker.getState(key)).toBeUndefined();
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });

  it("cools down immediately on 4xx responses (0 retries), then lets a call through", () => {
    let now = 100_000;
    const tracker = createRouteBackoffTracker();
    const key = 'POST:/arch/rpc:read_account_info:["bad"]';

    tracker.assertAllowed(key, now);
    tracker.recordFailure(
      key,
      { status: 400, retryAfterMs: null, message: "400 bad request" },
      now,
      () => 0,
    );

    now += INDEXER_ROUTE_COOLDOWN_MS - 1;
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
    now += 1;
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });

  it("cools down immediately on Hub 502 wrapping an upstream 4xx (other than 404/429)", () => {
    let now = 100_000;
    const tracker = createRouteBackoffTracker();
    const key = "GET:/btc/address/bad-addr/runes";

    tracker.assertAllowed(key, now);
    tracker.recordFailure(
      key,
      {
        status: 502,
        upstreamStatus: 400,
        retryAfterMs: null,
        message: "Indexer error 400 Bad Request",
      },
      now,
      () => 0,
    );

    now += INDEXER_ROUTE_COOLDOWN_MS - 1;
    expect(() => tracker.assertAllowed(key, now)).toThrow(HubIndexerError);
    now += 1;
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });

  it("does not cool down on Hub 502 wrapping upstream 404", () => {
    const now = 100_000;
    const tracker = createRouteBackoffTracker();
    const key = "GET:/btc/address/unseen/runes";

    tracker.assertAllowed(key, now);
    tracker.recordFailure(
      key,
      {
        status: 502,
        upstreamStatus: 404,
        retryAfterMs: null,
        message: "Indexer error 404 Not Found",
      },
      now,
      () => 0,
    );

    // Upstream 404 is treated as an unseen address, not a client error to lock out.
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });

  it("does not double-escalate concurrent in-flight failures", () => {
    let now = 100_000;
    const tracker = createRouteBackoffTracker();
    const key = "GET:/btc/address/bc1pconcurrent/runes";

    // Two concurrent requests fail at the same instant.
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502" },
      now,
      () => 0,
    );
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502" },
      now,
      () => 0,
    );

    // Only 1 failure counted -> backoff is 5_000ms (not 10_000ms).
    now += INDEXER_ROUTE_BASE_BACKOFF_MS;
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });

  it("clears failure state after a successful response", () => {
    let now = 100_000;
    const tracker = createRouteBackoffTracker();
    const key = "GET:/btc/address/bc1pflaky/inscriptions";

    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502" },
      now,
      () => 0,
    );
    now += INDEXER_ROUTE_BASE_BACKOFF_MS;
    tracker.assertAllowed(key, now);
    tracker.recordSuccess(key);

    // Next failure starts back at attempt 1 (5_000ms), not attempt 2 (10_000ms).
    tracker.recordFailure(
      key,
      { status: 502, upstreamStatus: 500, retryAfterMs: null, message: "502" },
      now,
      () => 0,
    );
    now += INDEXER_ROUTE_BASE_BACKOFF_MS;
    expect(() => tracker.assertAllowed(key, now)).not.toThrow();
  });
});

describe("ArchHubIndexerClient route backoff integration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.spyOn(Math, "random").mockReturnValue(0);
    hubIndexerRouteBackoff.clear();
  });

  afterEach(() => {
    hubIndexerRouteBackoff.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function makeClient(fetchMock: ReturnType<typeof vi.fn>) {
    return new ArchHubIndexerClient({
      hubBaseUrl: "https://hub.test",
      hubApiKey: "test-key",
      installId: "00000000-0000-4000-8000-000000000001",
      network: "mainnet",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
  }

  function make502Response(retryAfterSec?: number): Response {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (retryAfterSec !== undefined) headers["retry-after"] = String(retryAfterSec);
    return new Response(
      JSON.stringify({
        statusCode: 502,
        message: "Indexer error 500 Internal Server Error: upstream exploded",
      }),
      { status: 502, statusText: "Bad Gateway", headers },
    );
  }

  it("caps retries at 3 (4 total fetches), then recovers after the cooldown on getBtcAddressRunes", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => make502Response(45));
    const client = makeClient(fetchMock);

    // Backoff doubles from Retry-After: 45s -> 90s -> 180s, so advance 200s per step.
    for (let i = 0; i <= INDEXER_ROUTE_MAX_RETRIES; i++) {
      await expect(client.getBtcAddressRunes("bc1pnoisy")).rejects.toThrow(HubIndexerError);
      vi.advanceTimersByTime(200_000);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1 + INDEXER_ROUTE_MAX_RETRIES);

    // 200s into the cooldown: polling stays local.
    for (let i = 0; i < 20; i++) {
      await expect(client.getBtcAddressRunes("bc1pnoisy")).rejects.toThrow(HubIndexerError);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1 + INDEXER_ROUTE_MAX_RETRIES);

    // Once the cooldown is over the route recovers without a reload.
    vi.advanceTimersByTime(INDEXER_ROUTE_COOLDOWN_MS - 200_000);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ balances: [] }), { status: 200 }));
    await expect(client.getBtcAddressRunes("bc1pnoisy")).resolves.toEqual({ balances: [] });
    await expect(client.getBtcAddressRunes("bc1pnoisy")).resolves.toEqual({ balances: [] });
  });

  it("stops immediately on 4xx for rpc and getBtcAddressInscriptions without retrying", async () => {
    const fetchMock = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ statusCode: 400, message: "Bad Request" }), {
          status: 400,
          statusText: "Bad Request",
          headers: { "content-type": "application/json" },
        }),
    );
    const client = makeClient(fetchMock);

    for (let i = 0; i < 5; i++) {
      await expect(client.rpc("read_account_info", ["bad-pubkey"])).rejects.toThrow(
        HubIndexerError,
      );
      await expect(client.getBtcAddressInscriptions("bad-btc-addr")).rejects.toThrow(
        HubIndexerError,
      );
      vi.advanceTimersByTime(INDEXER_ROUTE_COOLDOWN_MS / 10);
    }

    // Exactly 1 fetch per failing route, 0 retries.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("isolates backoff per address and route", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("bc1pbad")) return make502Response(45);
      return new Response(JSON.stringify({ address: "bc1pgood", balances: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = makeClient(fetchMock);

    await expect(client.getBtcAddressRunes("bc1pbad")).rejects.toThrow(HubIndexerError);
    // Repeat on bc1pbad is blocked locally (no fetch).
    await expect(client.getBtcAddressRunes("bc1pbad")).rejects.toThrow(HubIndexerError);
    // Different address succeeds immediately.
    const ok = await client.getBtcAddressRunes("bc1pgood");
    expect(ok).toEqual({ address: "bc1pgood", balances: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
