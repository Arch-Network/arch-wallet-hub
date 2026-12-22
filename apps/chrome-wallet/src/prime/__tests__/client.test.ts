import { describe, expect, it, vi } from "vitest";
import { TIMEOUT_ERROR_CODE } from "../../utils/timeout";
import { ArchPrimeClient, toXOnlyHex } from "../client";

const COMPRESSED_PUBKEY = "02" + "a".repeat(64);
const X_ONLY_HEX = "a".repeat(64);
const ARCH_ADDR = "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("toXOnlyHex", () => {
  it("normalizes compressed and x-only public keys", () => {
    expect(toXOnlyHex(COMPRESSED_PUBKEY)).toBe(X_ONLY_HEX);
    expect(toXOnlyHex("03" + "B".repeat(64))).toBe("b".repeat(64));
    expect(toXOnlyHex("0x" + X_ONLY_HEX)).toBe(X_ONLY_HEX);
    expect(toXOnlyHex("not-hex")).toBeNull();
    expect(toXOnlyHex(undefined)).toBeNull();
  });
});

describe("ArchPrimeClient", () => {
  it("short-circuits on testnet4 without issuing network requests", async () => {
    const fetchMock = vi.fn();
    const client = new ArchPrimeClient({ fetchImpl: fetchMock as unknown as typeof fetch });

    const snap = await client.getPortfolio({
      network: "testnet4",
      publicKeyHex: COMPRESSED_PUBKEY,
      archAddress: ARCH_ADDR,
    });

    expect(snap.status).toBe("testnet");
    expect(snap.account).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("parses active perps account, markets, bridge history, and readiness on mainnet", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe("omit");
      const url = String(input);
      if (url.endsWith("/api/perps/v1/info")) {
        return jsonResponse({ collateral_decimals: 6, network: "mainnet" });
      }
      if (url.endsWith("/api/perps/v2/markets")) {
        return jsonResponse([
          { market: 0, symbol: "BTC-PERP", lots_per_unit: 1000, initial_margin_ppm: 50_000 },
          { market: 1, symbol: "SOL-PERP", lots_per_unit: 100, initial_margin_ppm: 100_000 },
        ]);
      }
      if (url.includes(`/api/perps/v1/account?account=${X_ONLY_HEX}`)) {
        return jsonResponse({
          settled: 14_000_000_000,
          pending: 178_320_000,
          equity: 14_820_500_000,
          initial_margin: 3_726_300_000,
          maintenance_margin: 1_863_150_000,
          free_collateral: 11_094_200_000,
          cash_withdrawable: 10_452_020_000,
          maintenance_backing: 10_125_815_218,
          cross_cash: 0,
          locked: 0,
          leverage: { "0": 500 },
          orders: [{ id: "ord-1" }],
          positions: [
            {
              market: 0,
              size: 150, // 0.15 BTC
              entry_price: 44_120_000, // 44,120 * 1e6 / 1000
              mark_price: 45_370_000,
              unrealized_pnl: 518_400_000,
              isolated: false,
              margin: 0,
              liquidation_price: 31_420_000,
            },
            {
              market: 1,
              size: -1250, // -12.5 SOL
              entry_price: 584_200, // 58.42 * 1e6 / 100
              mark_price: 578_300,
              unrealized_pnl: 123_780_000,
              isolated: true,
              margin: 180_000_000,
              liquidation_price: 712_500,
            },
          ],
        });
      }
      if (url.includes(`/api/deposit/v1/history/${ARCH_ADDR}`)) {
        return jsonResponse({
          complete: true,
          items: [
            {
              kind: "watch",
              nonce: 1,
              observation: { state: "watching" },
            },
            {
              kind: "deposit",
              outpoint: "abc:0",
              gross_amount_sats: "5000000",
              route: { destination: "wallet" },
              observation: { state: "confirming", confirmations: 1, value_sats: "5000000" },
            },
            {
              kind: "deposit",
              outpoint: "def:1",
              gross_amount_sats: "12000000",
              route: { destination: "wallet" },
              observation: { state: "claimed", confirmations: 6, value_sats: "12000000" },
            },
          ],
        });
      }
      if (url.endsWith("/api/deposit/readyz")) {
        return jsonResponse({
          ready: true,
          holds: [],
          current: { paused: { deposits: false, withdrawals: false }, low_liquidity: false },
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });

    const client = new ArchPrimeClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const snap = await client.getPortfolio({
      network: "mainnet",
      publicKeyHex: COMPRESSED_PUBKEY,
      archAddress: ARCH_ADDR,
    });

    expect(snap.status).toBe("ok");
    expect(snap.health).toBe("healthy");
    expect(snap.account?.equity).toBe(14_820.5);
    expect(snap.account?.freeCollateral).toBe(11_094.2);
    expect(snap.account?.withdrawable).toBe(10_452.02);
    expect(snap.account?.unrealizedPnl).toBeCloseTo(642.18, 2);
    expect(snap.account?.isolatedMargin).toBe(180);
    expect(snap.account?.openOrdersCount).toBe(1);
    expect(snap.account?.marginRatioPct).toBe(18.4);

    expect(snap.account?.positions).toHaveLength(2);
    expect(snap.account?.positions[0]).toMatchObject({
      symbol: "BTC-PERP",
      side: "long",
      marginMode: "cross",
      size: 0.15,
      sizeUnit: "BTC",
      leverage: 5,
      markPrice: 45_370,
      liquidationPrice: 31_420,
    });
    expect(snap.account?.positions[1]).toMatchObject({
      symbol: "SOL-PERP",
      side: "short",
      marginMode: "isolated",
      size: 12.5,
      sizeUnit: "SOL",
      margin: 180,
      liquidationPrice: 71.25,
    });

    // Filters out watch row, keeps 2 deposit items, 1 pending
    expect(snap.bridgeHistory).toHaveLength(2);
    expect(snap.pendingBridgeCount).toBe(1);
    expect(snap.bridgeHistory[0]).toMatchObject({
      kind: "deposit",
      amountSats: 5_000_000,
      pending: true,
      confirmations: 1,
    });
    expect(snap.bridgeReadiness?.ready).toBe(true);
  });

  it("handles 422 unknown_account and empty deposit history cleanly as status empty", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/perps/v1/account")) {
        return jsonResponse({ error: "unknown_account", message: "the account does not exist on chain" }, 422);
      }
      if (url.includes("/api/deposit/v1/history/")) {
        return jsonResponse({ complete: true, items: [] });
      }
      if (url.endsWith("/api/perps/v1/info")) return jsonResponse({ collateral_decimals: 6 });
      if (url.endsWith("/api/perps/v2/markets")) return jsonResponse([]);
      if (url.endsWith("/api/deposit/readyz")) return jsonResponse({ ready: true, holds: [], current: {} });
      return jsonResponse({}, 404);
    });

    const client = new ArchPrimeClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const snap = await client.getPortfolio({
      network: "mainnet",
      publicKeyHex: COMPRESSED_PUBKEY,
      archAddress: ARCH_ADDR,
    });

    expect(snap.status).toBe("empty");
    expect(snap.account).toBeNull();
    expect(snap.bridgeHistory).toEqual([]);
  });

  it("caches within TTL and bypasses cache when force is true", async () => {
    let clock = 1_000;
    let accountCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/perps/v1/account")) {
        accountCalls++;
        return jsonResponse({ error: "unknown_account" }, 422);
      }
      if (url.endsWith("/api/perps/v1/info")) return jsonResponse({ collateral_decimals: 6 });
      if (url.endsWith("/api/perps/v2/markets")) return jsonResponse([]);
      if (url.includes("/api/deposit/v1/history/")) return jsonResponse({ items: [] });
      return jsonResponse({ ready: true, holds: [], current: {} });
    });

    const client = new ArchPrimeClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheTtlMs: 10_000,
      now: () => clock,
    });

    await client.getPortfolio({ network: "mainnet", publicKeyHex: COMPRESSED_PUBKEY, archAddress: ARCH_ADDR });
    clock += 5_000;
    await client.getPortfolio({ network: "mainnet", publicKeyHex: COMPRESSED_PUBKEY, archAddress: ARCH_ADDR });
    expect(accountCalls).toBe(1);

    await client.getPortfolio({
      network: "mainnet",
      publicKeyHex: COMPRESSED_PUBKEY,
      archAddress: ARCH_ADDR,
      force: true,
    });
    expect(accountCalls).toBe(2);
  });

  it("doesn't cache a read that was under way when the cache was cleared", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let accountCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes("/api/perps/v1/account")) return jsonResponse({});
      accountCalls++;
      await held;
      return jsonResponse({ error: "unknown_account" }, 422);
    });
    const client = new ArchPrimeClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const read = () =>
      client.getPortfolio({ network: "mainnet", publicKeyHex: COMPRESSED_PUBKEY, archAddress: ARCH_ADDR });

    const slow = read();
    client.clearCache();
    release();
    await slow;
    await read();
    expect(accountCalls).toBe(2);
  });

  it("returns typed TIMEOUT errorCode when upstream hangs past timeoutMs", async () => {
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const client = new ArchPrimeClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      timeoutMs: 30,
    });

    const snap = await client.getPortfolio({
      network: "mainnet",
      publicKeyHex: COMPRESSED_PUBKEY,
      archAddress: ARCH_ADDR,
    });

    expect(snap.status).toBe("error");
    expect(snap.errorCode).toBe(TIMEOUT_ERROR_CODE);
  });
});
