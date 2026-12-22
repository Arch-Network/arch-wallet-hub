import type { NetworkId } from "../state/types";
import { deriveArchAccountAddress } from "../utils/arch-address";
import { isTimeoutError, TIMEOUT_ERROR_CODE, TimeoutError, withTimeout } from "../utils/timeout";
import { computeLiquidationDistancePct, computeMarginRatioPct, evaluatePrimeHealth } from "./health";
import {
  ARCH_PRIME_API_BASE_URL,
  type PrimeBridgeItem,
  type PrimeBridgeReadiness,
  type PrimePerpsAccount,
  type PrimePortfolioSnapshot,
  type PrimePosition,
} from "./types";

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_CACHE_TTL_MS = 20_000;
const METADATA_CACHE_TTL_MS = 60_000;
const INFO_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_COLLATERAL_DECIMALS = 6;
const SETTLED_BRIDGE_STATES = new Set(["claimed", "completed"]);

interface MarketMeta {
  market: number;
  symbol: string;
  lotsPerUnit: number;
  maxLeverage: number | null;
}

interface RawPerpsPosition {
  market?: number;
  symbol?: string;
  size?: number | string;
  entry_price?: number | string;
  mark_price?: number | string;
  unrealized_pnl?: number | string;
  isolated?: boolean;
  margin?: number | string;
  liquidation_price?: number | string | null;
}

interface RawPerpsAccount {
  settled?: number | string;
  pending?: number | string;
  equity?: number | string;
  initial_margin?: number | string;
  maintenance_margin?: number | string;
  free_collateral?: number | string;
  cash_withdrawable?: number | string | null;
  maintenance_backing?: number | string | null;
  cross_cash?: number | string | null;
  locked?: number | string;
  positions?: RawPerpsPosition[];
  orders?: unknown[];
  leverage?: Record<string, number | string>;
}

interface RawDepositHistoryItem {
  kind?: string;
  outpoint?: string;
  nonce?: string | number;
  gross_amount_sats?: string | number | null;
  route?: { destination?: string | null } | null;
  observation?: {
    state?: string | null;
    observed_at?: string | null;
    confirmations?: number | null;
    value_sats?: string | number | null;
    minted_sats?: string | number | null;
    arch_txid?: string | null;
    payout_txid?: string | null;
  } | null;
}

export interface PrimeClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface PrimeAccountInput {
  network: NetworkId;
  publicKeyHex?: string;
  archAddress?: string;
  force?: boolean;
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : fallback;
  if (typeof v === "string" && v.trim() !== "") {
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Extract the 64-lowercase-hex x-only public key expected by /api/perps/v1/account. */
export function toXOnlyHex(publicKeyHex: string | undefined): string | null {
  if (!publicKeyHex) return null;
  const clean = publicKeyHex.trim().toLowerCase().replace(/^0x/, "");
  const xOnly = clean.length === 66 && (clean.startsWith("02") || clean.startsWith("03"))
    ? clean.slice(2)
    : clean;
  return /^[0-9a-f]{64}$/.test(xOnly) ? xOnly : null;
}

function sizeUnitFromSymbol(symbol: string): string {
  const dash = symbol.indexOf("-");
  return dash > 0 ? symbol.slice(0, dash) : symbol;
}

function parsePerpsAccount(
  raw: RawPerpsAccount,
  decimals: number,
  marketsById: Map<number, MarketMeta>,
): PrimePerpsAccount {
  const scale = 10 ** decimals;
  const settled = toNum(raw.settled);
  const pending = toNum(raw.pending);
  const equityAtoms = toNum(raw.equity);
  const initAtoms = toNum(raw.initial_margin);
  const maintAtoms = toNum(raw.maintenance_margin);
  const freeAtoms = toNum(raw.free_collateral);
  const locked = toNum(raw.locked);

  let withdrawableAtoms: number;
  if (locked > 0) {
    withdrawableAtoms = 0;
  } else if (raw.cash_withdrawable !== undefined && raw.cash_withdrawable !== null) {
    withdrawableAtoms = Math.max(0, toNum(raw.cash_withdrawable));
  } else {
    withdrawableAtoms = Math.max(0, Math.min(freeAtoms, settled + Math.min(0, pending)));
  }

  let isolatedMarginAtoms = 0;
  let unrealizedPnlAtoms = 0;
  const positions: PrimePosition[] = [];

  for (const pos of Array.isArray(raw.positions) ? raw.positions : []) {
    const rawSize = toNum(pos.size);
    if (rawSize === 0) continue;

    const marketId = toNum(pos.market, -1);
    const meta = marketsById.get(marketId);
    const symbol = (typeof pos.symbol === "string" && pos.symbol) || meta?.symbol || `MARKET-${marketId}`;
    const lotsPerUnit = meta && meta.lotsPerUnit > 0 ? meta.lotsPerUnit : 1;
    const side: "long" | "short" = rawSize > 0 ? "long" : "short";
    const size = Math.abs(rawSize) / lotsPerUnit;
    const entryPrice = (toNum(pos.entry_price) * lotsPerUnit) / scale;
    const markPrice = (toNum(pos.mark_price) * lotsPerUnit) / scale;
    const posUnrealizedAtoms = toNum(pos.unrealized_pnl);
    const posMarginAtoms = toNum(pos.margin);
    const rawLiq = toNullableNum(pos.liquidation_price);
    const liquidationPrice = rawLiq !== null && rawLiq > 0 ? (rawLiq * lotsPerUnit) / scale : null;

    isolatedMarginAtoms += posMarginAtoms;
    unrealizedPnlAtoms += posUnrealizedAtoms;

    const isolated = Boolean(pos.isolated);
    const marginUsd = posMarginAtoms / scale;
    let leverage: number | null = null;
    if (isolated && marginUsd > 0 && markPrice > 0) {
      const notional = size * markPrice;
      leverage = Math.round((notional / marginUsd) * 10) / 10;
    } else if (!isolated) {
      const levHundredths = raw.leverage?.[String(marketId)];
      const parsedLev = toNullableNum(levHundredths);
      if (parsedLev !== null && parsedLev > 0) {
        leverage = Math.round((parsedLev / 100) * 10) / 10;
      } else if (meta?.maxLeverage) {
        leverage = meta.maxLeverage;
      }
    }

    positions.push({
      market: marketId,
      symbol,
      side,
      marginMode: isolated ? "isolated" : "cross",
      size,
      sizeUnit: sizeUnitFromSymbol(symbol),
      entryPrice,
      markPrice,
      unrealizedPnl: posUnrealizedAtoms / scale,
      margin: marginUsd,
      leverage,
      liquidationPrice,
      liquidationDistancePct: computeLiquidationDistancePct(markPrice, liquidationPrice, side),
    });
  }

  const marginRatioPct = computeMarginRatioPct({
    maintenance_margin: maintAtoms,
    free_collateral: freeAtoms,
    initial_margin: initAtoms,
    maintenance_backing: toNullableNum(raw.maintenance_backing),
    cross_cash: toNullableNum(raw.cross_cash),
  });

  return {
    equity: equityAtoms / scale,
    freeCollateral: freeAtoms / scale,
    withdrawable: withdrawableAtoms / scale,
    initialMargin: initAtoms / scale,
    maintenanceMargin: maintAtoms / scale,
    isolatedMargin: isolatedMarginAtoms / scale,
    unrealizedPnl: unrealizedPnlAtoms / scale,
    marginRatioPct,
    openOrdersCount: Array.isArray(raw.orders) ? raw.orders.length : 0,
    positions,
  };
}

function parseBridgeHistory(payload: unknown): PrimeBridgeItem[] {
  const items = (payload as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];

  const result: PrimeBridgeItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const row = items[i] as RawDepositHistoryItem;
    if (row?.kind !== "deposit" && row?.kind !== "withdrawal") continue;
    const obs = row.observation ?? null;
    const state = typeof obs?.state === "string" && obs.state ? obs.state : "pending";
    const rawSats = obs?.value_sats ?? row.gross_amount_sats ?? obs?.minted_sats ?? null;
    const amountSats = toNullableNum(rawSats);
    const id = String(row.outpoint || row.nonce || `${row.kind}-${i}`);
    result.push({
      id,
      kind: row.kind,
      amountSats,
      state,
      pending: !SETTLED_BRIDGE_STATES.has(state.toLowerCase()),
      confirmations: toNullableNum(obs?.confirmations),
      destination: typeof row.route?.destination === "string" ? row.route.destination : null,
      observedAt: typeof obs?.observed_at === "string" ? obs.observed_at : null,
      txid:
        (typeof obs?.arch_txid === "string" && obs.arch_txid) ||
        (typeof obs?.payout_txid === "string" && obs.payout_txid) ||
        null,
    });
  }
  return result;
}

function parseBridgeReadiness(payload: unknown): PrimeBridgeReadiness | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const current = (p.current && typeof p.current === "object" ? p.current : {}) as Record<string, unknown>;
  const paused = (current.paused && typeof current.paused === "object" ? current.paused : {}) as Record<string, unknown>;
  const holds = Array.isArray(p.holds) ? p.holds.filter((h): h is string => typeof h === "string") : [];
  return {
    ready: Boolean(p.ready),
    depositsPaused: Boolean(paused.deposits),
    withdrawalsPaused: Boolean(paused.withdrawals),
    lowLiquidity: Boolean(current.low_liquidity),
    holds,
  };
}

export class ArchPrimeClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;

  private infoCache: { decimals: number; expiresAt: number } | null = null;
  private marketsCache: { map: Map<number, MarketMeta>; expiresAt: number } | null = null;
  private portfolioCache = new Map<string, { snapshot: PrimePortfolioSnapshot; expiresAt: number }>();
  private cacheGeneration = 0;

  constructor(options: PrimeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? ARCH_PRIME_API_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** Also keeps reads already under way from being cached. */
  clearCache(): void {
    this.cacheGeneration++;
    this.portfolioCache.clear();
  }

  private async fetchJson(
    path: string,
    opts: { acceptStatuses?: number[] } = {},
  ): Promise<{ status: number; body: unknown }> {
    const controller = new AbortController();
    const url = `${this.baseUrl}${path}`;
    const requestPromise = this.fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      signal: controller.signal,
    }).then(async (res) => {
      const text = await res.text();
      let body: unknown = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
      }
      if (!res.ok && !opts.acceptStatuses?.includes(res.status)) {
        throw new Error(`Arch Prime API returned HTTP ${res.status}`);
      }
      return { status: res.status, body };
    });

    try {
      return await withTimeout(
        requestPromise,
        this.timeoutMs,
        `Arch Prime request timed out after ${this.timeoutMs}ms`,
      );
    } catch (err) {
      controller.abort();
      if (isTimeoutError(err)) {
        throw err instanceof TimeoutError
          ? err
          : new TimeoutError(`Arch Prime request timed out after ${this.timeoutMs}ms`, { cause: err });
      }
      throw err;
    }
  }

  private async getCollateralDecimals(): Promise<number> {
    const t = this.now();
    if (this.infoCache && this.infoCache.expiresAt > t) {
      return this.infoCache.decimals;
    }
    try {
      const { body } = await this.fetchJson("/api/perps/v1/info");
      const rawDecimals = (body as { collateral_decimals?: unknown } | null)?.collateral_decimals;
      const decimals =
        typeof rawDecimals === "number" && Number.isInteger(rawDecimals) && rawDecimals >= 0 && rawDecimals <= 12
          ? rawDecimals
          : DEFAULT_COLLATERAL_DECIMALS;
      this.infoCache = { decimals, expiresAt: t + INFO_CACHE_TTL_MS };
      return decimals;
    } catch {
      return this.infoCache?.decimals ?? DEFAULT_COLLATERAL_DECIMALS;
    }
  }

  private async getMarkets(): Promise<Map<number, MarketMeta>> {
    const t = this.now();
    if (this.marketsCache && this.marketsCache.expiresAt > t) {
      return this.marketsCache.map;
    }
    try {
      const { body } = await this.fetchJson("/api/perps/v2/markets");
      const list = Array.isArray(body)
        ? body
        : Array.isArray((body as { markets?: unknown } | null)?.markets)
          ? (body as { markets: unknown[] }).markets
          : [];
      const map = new Map<number, MarketMeta>();
      for (const item of list) {
        const m = item as Record<string, unknown>;
        const id = toNullableNum(m.market ?? m.id);
        if (id === null) continue;
        const symbol = typeof m.symbol === "string" && m.symbol ? m.symbol : `MARKET-${id}`;
        const lotsPerUnit = Math.max(1, toNum(m.lots_per_unit, 1));
        const initPpm = toNullableNum(m.initial_margin_ppm);
        const maxLeverage = initPpm && initPpm > 0 ? Math.round((1_000_000 / initPpm) * 10) / 10 : null;
        map.set(id, { market: id, symbol, lotsPerUnit, maxLeverage });
      }
      this.marketsCache = { map, expiresAt: t + METADATA_CACHE_TTL_MS };
      return map;
    } catch {
      return this.marketsCache?.map ?? new Map<number, MarketMeta>();
    }
  }

  private async fetchPerpsAccount(xOnlyHex: string): Promise<RawPerpsAccount | null> {
    const { status, body } = await this.fetchJson(
      `/api/perps/v1/account?account=${encodeURIComponent(xOnlyHex)}`,
      { acceptStatuses: [404, 422] },
    );
    if (status === 404 || status === 422) {
      return null;
    }
    if (!body || typeof body !== "object") return null;
    return body as RawPerpsAccount;
  }

  private async fetchBridgeHistory(archAddress: string): Promise<PrimeBridgeItem[]> {
    try {
      const { status, body } = await this.fetchJson(
        `/api/deposit/v1/history/${encodeURIComponent(archAddress)}?limit=10`,
        { acceptStatuses: [404] },
      );
      if (status === 404) return [];
      return parseBridgeHistory(body);
    } catch {
      return [];
    }
  }

  private async fetchBridgeReadiness(): Promise<PrimeBridgeReadiness | null> {
    try {
      const { body } = await this.fetchJson("/api/deposit/readyz", { acceptStatuses: [503] });
      return parseBridgeReadiness(body);
    } catch {
      return null;
    }
  }

  async getPortfolio(input: PrimeAccountInput): Promise<PrimePortfolioSnapshot> {
    const t = this.now();
    if (input.network !== "mainnet") {
      return {
        status: "testnet",
        network: input.network,
        fetchedAt: t,
        account: null,
        bridgeHistory: [],
        pendingBridgeCount: 0,
        bridgeReadiness: null,
        health: "healthy",
        nearestLiqDistancePct: null,
      };
    }

    const xOnlyHex = toXOnlyHex(input.publicKeyHex);
    const archAddress =
      input.archAddress?.trim() ||
      (xOnlyHex ? deriveArchAccountAddress(xOnlyHex) : "");

    if (!xOnlyHex && !archAddress) {
      return {
        status: "empty",
        network: input.network,
        fetchedAt: t,
        account: null,
        bridgeHistory: [],
        pendingBridgeCount: 0,
        bridgeReadiness: null,
        health: "healthy",
        nearestLiqDistancePct: null,
      };
    }

    const cacheKey = `${input.network}:${xOnlyHex ?? ""}:${archAddress}`;
    if (!input.force) {
      const cached = this.portfolioCache.get(cacheKey);
      if (cached && cached.expiresAt > t) {
        return cached.snapshot;
      }
    }

    const generation = this.cacheGeneration;
    try {
      const [decimals, markets, rawAccount, bridgeHistory, bridgeReadiness] = await Promise.all([
        this.getCollateralDecimals(),
        this.getMarkets(),
        xOnlyHex ? this.fetchPerpsAccount(xOnlyHex) : Promise.resolve(null),
        archAddress ? this.fetchBridgeHistory(archAddress) : Promise.resolve([]),
        this.fetchBridgeReadiness(),
      ]);

      const account = rawAccount ? parsePerpsAccount(rawAccount, decimals, markets) : null;
      const pendingBridgeCount = bridgeHistory.filter((item) => item.pending).length;
      const evalResult = evaluatePrimeHealth(account);

      const hasActivity =
        (account !== null &&
          (account.positions.length > 0 ||
            account.openOrdersCount > 0 ||
            account.equity > 0 ||
            account.freeCollateral > 0)) ||
        bridgeHistory.length > 0;

      const snapshot: PrimePortfolioSnapshot = {
        status: hasActivity ? "ok" : "empty",
        network: input.network,
        fetchedAt: this.now(),
        account,
        bridgeHistory,
        pendingBridgeCount,
        bridgeReadiness,
        health: evalResult.health,
        nearestLiqDistancePct: evalResult.nearestLiqDistancePct,
      };

      if (generation === this.cacheGeneration) {
        this.portfolioCache.set(cacheKey, {
          snapshot,
          expiresAt: this.now() + this.cacheTtlMs,
        });
      }
      return snapshot;
    } catch (err) {
      const timedOut = isTimeoutError(err);
      return {
        status: "error",
        network: input.network,
        fetchedAt: this.now(),
        account: null,
        bridgeHistory: [],
        pendingBridgeCount: 0,
        bridgeReadiness: null,
        health: "healthy",
        nearestLiqDistancePct: null,
        error: timedOut
          ? "Arch Prime took too long to respond. Try again in a moment."
          : "Could not load Arch Prime portfolio right now.",
        ...(timedOut ? { errorCode: TIMEOUT_ERROR_CODE } : {}),
      };
    }
  }
}
