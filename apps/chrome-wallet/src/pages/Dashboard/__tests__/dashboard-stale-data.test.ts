// @vitest-environment happy-dom
/**
 * The dashboard only shows data for the account and network on screen:
 * a slow load for the previous account is dropped, and a token or
 * activity list that couldn't be read offers a retry instead of a
 * skeleton that never resolves or an "empty" wallet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const localListeners = new Set<(changes: Record<string, unknown>) => void>();
  const area = (listeners?: Set<(changes: Record<string, unknown>) => void>) => ({
    async get() {
      return {};
    },
    async set() {},
    async remove() {},
    onChanged: {
      addListener(l: any) {
        listeners?.add(l);
      },
      removeListener(l: any) {
        listeners?.delete(l);
      },
    },
  });
  (globalThis as any).chrome = { storage: { session: area(), local: area(localListeners) } };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    localListeners,
    account: "a",
    satsFor: {} as Record<string, number>,
    /** Accounts whose reads wait until released. */
    gates: {} as Record<string, Promise<void>>,
    tokensFail: false,
    txsFail: false,
    indexerFails: false,
    btcSats: 0,
  };
});

function accountOf(address: string): string {
  return address.replace(/^(tb1pdash|ArchDash)/, "");
}

vi.mock("../../../state/wallet-store", async () => {
  const { DEFAULT_STATE } = await import("../../../state/types");
  return {
    walletStore: {
      getState: async () => ({
        ...DEFAULT_STATE,
        initialized: true,
        locked: false,
        network: "testnet4",
        activeAccountId: `acct-${h.account}`,
        accounts: [
          {
            id: `acct-${h.account}`,
            kind: "turnkey",
            authMethod: "passkey",
            label: "Wallet",
            btcAddress: `tb1pdash${h.account}`,
            archAddress: `ArchDash${h.account}`,
            publicKeyHex: "",
          },
        ],
      }),
    },
  };
});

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
  const read = async <T>(address: string, value: T): Promise<T> => {
    await h.gates[accountOf(address)];
    return value;
  };
  const fakeIndexer = {
    network: "testnet",
    getAccountSummary: (a: string) => read(a, { address: a, lamports_balance: 0 }),
    getBtcAddressSummary: (a: string) =>
      read(a, { chain_stats: { funded_txo_sum: h.satsFor[accountOf(a)] ?? h.btcSats, spent_txo_sum: 0 } }),
    getAccountTransactionsV2: async (a: string) => {
      await h.gates[accountOf(a)];
      if (h.txsFail) throw new Error("Hub indexer error 503");
      return { transactions: [] };
    },
    getAccountTransactions: async (a: string) => {
      await h.gates[accountOf(a)];
      if (h.txsFail) throw new Error("Hub indexer error 503");
      return { transactions: [] };
    },
    getAccountTokens: async (a: string) => {
      await h.gates[accountOf(a)];
      if (h.tokensFail) throw new Error("Hub indexer error 503");
      return { tokens: [] };
    },
    getBtcAddressRunes: (a: string) => read(a, { balances: [] }),
    getBtcAddressInscriptions: (a: string) => read(a, { inscriptions: [] }),
    getBtcAddressTxs: async (a: string) => {
      await h.gates[accountOf(a)];
      if (h.txsFail) throw new Error("Hub indexer error 503");
      return [];
    },
  };
  return {
    ...(await importOriginal<typeof import("../../../utils/indexer")>()),
    getIndexer: async () => {
      if (h.indexerFails) throw new Error("Hub indexer error 503");
      return fakeIndexer;
    },
  };
});

const { default: Dashboard } = await import("../Dashboard");
const { formatBtcAmount } = await import("../../../utils/format");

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

async function switchAccount(account: string) {
  h.account = account;
  for (const l of h.localListeners) l({ arch_wallet_state: {} });
  await settle();
}

const assetBalances = (el: HTMLElement) =>
  [...el.querySelectorAll(".asset-balance")].map((n) => n.textContent);

function findButton(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find((b) => b.textContent === text);
}

describe("Dashboard stale data and failed sections", () => {
  beforeEach(() => {
    h.account = "a";
    h.satsFor = {};
    h.gates = {};
    h.tokensFail = false;
    h.txsFail = false;
    h.indexerFails = false;
    h.btcSats = 0;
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

  it("drops a slow load for the previous account after a switch", async () => {
    let releaseA = () => {};
    h.gates.a = new Promise<void>((r) => (releaseA = r));
    h.satsFor = { a: 111_111, b: 222_222 };
    const el = await renderDashboard();
    expect(el.querySelector(".skeleton-balance")).not.toBeNull();

    await switchAccount("b");
    expect(assetBalances(el)).toContain(formatBtcAmount(222_222));

    releaseA();
    await settle();
    expect(assetBalances(el)).toContain(formatBtcAmount(222_222));
    expect(assetBalances(el)).not.toContain(formatBtcAmount(111_111));
  });

  it("clears the previous account's balance while the new one loads", async () => {
    // Fresh account names: the overview caches reads by address.
    h.account = "c";
    h.satsFor = { c: 111_111, d: 222_222 };
    const el = await renderDashboard();
    expect(assetBalances(el)).toContain(formatBtcAmount(111_111));

    h.gates.d = new Promise<void>(() => {});
    await switchAccount("d");
    expect(assetBalances(el)).not.toContain(formatBtcAmount(111_111));
    expect(el.querySelector(".skeleton-balance")).not.toBeNull();
  });

  it("a failed token read offers a retry and doesn't call the wallet empty", async () => {
    h.account = "e";
    h.tokensFail = true;
    const el = await renderDashboard();

    expect(el.textContent).toContain("Couldn't load tokens");
    expect(el.textContent).not.toContain("Add Bitcoin to get started");
    expect(el.textContent).toContain("Token balances couldn't be loaded");

    h.tokensFail = false;
    findButton(el, "Retry")!.click();
    await settle();
    expect(el.textContent).not.toContain("Couldn't load tokens");
    expect(el.textContent).toContain("Add Bitcoin to get started");
  });

  it("a failed load offers a retry for recent activity instead of a skeleton", async () => {
    h.account = "f";
    h.indexerFails = true;
    h.btcSats = 50_000;
    const el = await renderDashboard();
    expect(el.textContent).toContain("Couldn't load recent activity");

    h.indexerFails = false;
    const retries = [...el.querySelectorAll("button")].filter((b) => b.textContent === "Retry");
    retries[retries.length - 1]!.click();
    await settle();
    expect(el.textContent).not.toContain("Couldn't load recent activity");
    expect(el.textContent).toContain("Your activity will show up here.");
  });

  it("failed activity endpoints offer a retry instead of claiming no recent transactions", async () => {
    h.account = "g";
    h.txsFail = true;
    h.btcSats = 50_000;
    const el = await renderDashboard();
    expect(el.textContent).toContain("Couldn't load recent activity");
    expect(el.textContent).not.toContain("Your activity will show up here.");

    h.txsFail = false;
    findButton(el, "Retry")!.click();
    await settle();
    expect(el.textContent).not.toContain("Couldn't load recent activity");
    expect(el.textContent).toContain("Your activity will show up here.");
  });
});
