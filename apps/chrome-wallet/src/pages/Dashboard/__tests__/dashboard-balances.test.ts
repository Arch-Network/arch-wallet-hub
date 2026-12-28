// @vitest-environment happy-dom
/**
 * A failed overview read is an unknown balance, not a zero one: the
 * Dashboard keeps the last good balance or shows its loading skeleton,
 * and a rate limit shows a busy countdown instead of an error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

type Mode = "ok" | "rate-limited" | "error";

const h = vi.hoisted(() => {
  const noopArea = {
    async get() {
      return {};
    },
    async set() {},
    async remove() {},
    onChanged: { addListener() {}, removeListener() {} },
  };
  (globalThis as any).chrome = { storage: { session: noopArea, local: noopArea } };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return { mode: "ok" as Mode, n: 0, account: {} as Record<string, unknown>, archReads: [] as string[], lamports: {} as Record<string, number> };
});

const BTC_SATS = 150_000;

vi.mock("../../../state/wallet-store", async () => {
  const { DEFAULT_STATE } = await import("../../../state/types");
  return {
    walletStore: {
      getState: async () => ({
        ...DEFAULT_STATE,
        initialized: true,
        locked: false,
        network: "testnet4",
        activeAccountId: `acct-${h.n}`,
        accounts: [
          {
            id: `acct-${h.n}`,
            kind: "turnkey",
            authMethod: "passkey",
            label: "Wallet",
            btcAddress: `tb1pdashboard${h.n}`,
            archAddress: `ArchDashboard${h.n}`,
            publicKeyHex: "",
            ...h.account,
          },
        ],
      }),
    },
  };
});

// log.ts lazily imports the optional `@sentry/browser`, which the DOM
// environment's import analysis refuses to resolve.
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));

vi.mock("../../../crypto/keystore-public", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../crypto/keystore-public")>()),
  keystoreStatus: { getMigrationStatus: async () => ({ kind: "fresh" }) },
}));

vi.mock("../../../utils/swap-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/swap-engine")>()),
  configureSwapEngineFromAppState() {},
}));

vi.mock("../../../utils/indexer", async (importOriginal) => {
  const { HubRateLimitError } = await import("../../../utils/hub-rate-limit");
  const read = async <T>(value: T): Promise<T> => {
    if (h.mode === "rate-limited") throw new HubRateLimitError(20_000);
    if (h.mode === "error") throw new Error("Hub indexer error 503");
    return value;
  };
  const readArch = <T>(address: string, value: T) => {
    h.archReads.push(address);
    return read(value);
  };
  const fakeIndexer = {
    network: "testnet",
    getAccountSummary: (address: string) => readArch(address, { address: "arch", lamports_balance: h.lamports[address] ?? 2_000_000_000 }),
    getBtcAddressSummary: () =>
      read({ chain_stats: { funded_txo_sum: BTC_SATS, spent_txo_sum: 0 } }),
    getAccountTransactionsV2: (address: string) => readArch(address, { transactions: [] }),
    getAccountTransactions: (address: string) => readArch(address, { transactions: [] }),
    getAccountTokens: (address: string) => readArch(address, { tokens: [] }),
    getBtcAddressRunes: () => read({ balances: [] }),
    getBtcAddressInscriptions: () => read({ inscriptions: [] }),
    getBtcAddressTxs: () => read([]),
  };
  return {
    ...(await importOriginal<typeof import("../../../utils/indexer")>()),
    getIndexer: async () => fakeIndexer,
  };
});

const { default: Dashboard } = await import("../Dashboard");
const { formatAmountText, formatBtcAmount } = await import("../../../utils/format");
/** A BTC amount as a Home row shows it. */
const btcText = (sats: number) => formatAmountText(formatBtcAmount(sats));

let root: Root | null = null;
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function renderDashboard() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  root.render(createElement(MemoryRouter, null, createElement(Dashboard)));
  await settle();
  return el;
}

const assetBalances = (el: HTMLElement) =>
  [...el.querySelectorAll(".asset-balance")].map((n) => n.textContent);

describe("Dashboard balances on a failed overview", () => {
  beforeEach(() => {
    h.n += 1;
    h.account = {};
    h.archReads.length = 0;
    // Price lookups (CoinGecko) are not under test and must not hit the network.
    vi.stubGlobal("fetch", async () => {
      throw new Error("network disabled in tests");
    });
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("rate limited with nothing loaded yet: skeleton and a busy countdown, never 0", async () => {
    h.mode = "rate-limited";
    const el = await renderDashboard();

    expect(el.querySelector(".skeleton-balance")).not.toBeNull();
    expect(assetBalances(el)).toEqual([]);
    expect(assetBalances(el)).not.toContain(btcText(0));
    expect(el.querySelector(".warning-banner")?.textContent).toMatch(/Busy right now\. Retrying in 2\ds/);
    expect(el.querySelector(".error-banner")).toBeNull();
  });

  it("a failed refresh keeps the last good balance", async () => {
    h.mode = "ok";
    const el = await renderDashboard();
    expect(assetBalances(el)).toContain(btcText(BTC_SATS));

    h.mode = "error";
    el.querySelector<HTMLButtonElement>('[aria-label="Refresh balances"]')!.click();
    await settle();

    expect(assetBalances(el)).toContain(btcText(BTC_SATS));
    expect(assetBalances(el)).not.toContain(btcText(0));
    expect(el.querySelector(".error-banner")?.textContent).toContain("Couldn't load your balances");
  });

  it.each([
    ["previous", true],
    ["current", false],
  ])("a seed wallet viewing its %s address shows that address's ARCH, tokens and activity", async (_, viewing) => {
    h.mode = "ok";
    const key = (name: string) => ({
      btcAddress: `tb1p${name}${h.n}`,
      publicKeyHex: "",
      archAddress: `Arch${name}${h.n}`,
    });
    const current = key("current");
    const previous = { ...key("previous"), network: "testnet4" };
    // As the store leaves it: the top-level fields are the key in use.
    h.account = {
      kind: "local",
      ...(viewing ? key("previous") : current),
      localKeys: { testnet4: current, mainnet: key("mainnet") },
      legacyLocalKey: previous,
      viewLegacyLocalKey: viewing,
    };
    h.lamports = { [previous.archAddress]: 7_000_000_000, [current.archAddress]: 3_000_000_000 };
    const el = await renderDashboard();

    expect(assetBalances(el)).toContain(viewing ? "7" : "3");
    expect(assetBalances(el)).not.toContain(viewing ? "3" : "7");
    // Tokens and activity too. While on the current address, Home also
    // reads the previous one, to say if it still holds anything.
    const shown = viewing ? previous.archAddress : current.archAddress;
    expect(h.archReads.filter((address) => address === shown).length).toBeGreaterThanOrEqual(3);
    if (viewing) expect(h.archReads).not.toContain(current.archAddress);
  });
});
