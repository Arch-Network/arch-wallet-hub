// @vitest-environment happy-dom
/**
 * A failed read on the Send page is an unknown balance, not a zero one:
 * it says so and offers a retry, and only an answered read may show 0 or
 * "No tokens held".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {}, removeListener() {} } };
  (globalThis as any).chrome = { storage: { session: area, local: area } };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    wallet: null as any,
    btc: async (): Promise<any> => ({}),
    arch: async (): Promise<any> => ({}),
    tokens: async (): Promise<any> => ({}),
  };
});

vi.mock("../../../hooks/useWallet", () => ({ useWallet: () => h.wallet }));
vi.mock("../../../hooks/useBtcUsdPrice", () => ({ useBtcUsdPrice: () => ({ price: null }) }));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../state/send-form-session", () => ({
  loadSendForm: async () => null,
  saveSendForm: async () => {},
  clearSendForm: async () => {},
}));
vi.mock("../../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/indexer")>()),
  getIndexer: async () => ({
    network: "testnet",
    getBtcAddressSummary: () => h.btc(),
    getAccountSummary: () => h.arch(),
    getAccountTokens: () => h.tokens(),
    getAccountTransactionsV2: async () => ({ transactions: [] }),
    getBtcFeeEstimates: async () => ({}),
  }),
}));

const { default: Send } = await import("../Send");
const { BALANCE_TIMEOUT_MS } = await import("../useSendBalances");
const { HubIndexerError } = await import("../../../utils/hub-error");

const fail = async () => {
  throw new HubIndexerError("Indexer error 500", { status: 502, upstreamStatus: 500 });
};
const unseen = async () => {
  throw new HubIndexerError("Indexer error 404 Not Found", { status: 502, upstreamStatus: 404 });
};
const btcOk = async () => ({ chain_stats: { funded_txo_sum: 150_000, spent_txo_sum: 0 } });
const archOk = async () => ({ address: "arch", lamports_balance: 2_000_000_000 });
const tokensOk = async () => ({ tokens: [] });

let n = 0;
let root: Root | null = null;
let el: HTMLDivElement;
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const balances = () => [...el.querySelectorAll(".send-asset-balance")].map((b) => b.textContent);
const errorText = () => el.querySelector('[role="alert"]')?.textContent;
const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

async function open() {
  root!.render(createElement(MemoryRouter, { initialEntries: ["/send"] }, createElement(Send)));
  await settle();
}

beforeEach(() => {
  n += 1; // a new account each time, so no overview is served from cache
  h.wallet = {
    activeAccount: {
      id: `acct-${n}`,
      kind: "turnkey",
      authMethod: "passkey",
      label: "Wallet",
      btcAddress: `tb1psend${n}`,
      archAddress: `ArchSend${n}`,
      publicKeyHex: "",
    },
    state: { network: "testnet4", recentRecipients: [] },
    addRecentRecipient: async () => {},
    removeRecentRecipient: async () => {},
  };
  h.btc = btcOk;
  h.arch = archOk;
  h.tokens = tokensOk;
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("Send balances", () => {
  it("an answered read shows the balances and an empty token list", async () => {
    await open();
    expect(balances()).toEqual(["0.00150000 BTC", "2.0000 ARCH"]);
    expect(el.textContent).toContain("No tokens held");
    expect(errorText()).toBeUndefined();
  });

  it("an address the indexer has never seen really holds 0", async () => {
    h.btc = h.arch = h.tokens = unseen;
    await open();
    expect(balances()).toEqual(["0.00000000 BTC", "0.0000 ARCH"]);
    expect(el.textContent).toContain("No tokens held");
    expect(errorText()).toBeUndefined();
  });

  it("failed reads are unavailable, and Retry loads them", async () => {
    h.btc = h.arch = h.tokens = fail;
    await open();
    expect(balances()).toEqual(["Unavailable", "Unavailable"]);
    expect(el.textContent).not.toContain("No tokens held");
    expect(errorText()).toMatch(/Couldn't load some balances/);

    h.btc = btcOk;
    h.arch = archOk;
    h.tokens = tokensOk;
    button("Retry")!.click();
    await settle();
    expect(balances()).toEqual(["0.00150000 BTC", "2.0000 ARCH"]);
    expect(el.textContent).toContain("No tokens held");
    expect(errorText()).toBeUndefined();
  });

  it("one failed read doesn't hide the others", async () => {
    h.tokens = fail;
    await open();
    expect(balances()).toEqual(["0.00150000 BTC", "2.0000 ARCH"]);
    expect(el.textContent).not.toContain("No tokens held");
    expect(errorText()).toMatch(/Couldn't load some balances/);
  });

  it("the form says the balance is unavailable and offers no MAX", async () => {
    h.btc = fail;
    await open();
    button("Bitcoin")!.click();
    await settle();
    expect(el.querySelector(".asset-summary-chip-balance-value")?.textContent).toBe("Unavailable");
    expect(errorText()).toMatch(/Couldn't load your Bitcoin balance/);
    expect(button("MAX")).toBeUndefined();

    h.btc = btcOk;
    button("Retry")!.click();
    await settle();
    expect(el.querySelector(".asset-summary-chip-balance-value")?.textContent).toBe("0.00150000 BTC");
    expect(button("MAX")).toBeDefined();
  });

  it("a read that never answers times out, and a late answer still lands", async () => {
    vi.useFakeTimers();
    let answer!: (tokens: unknown) => void;
    h.tokens = () => new Promise((resolve) => (answer = resolve));
    root!.render(createElement(MemoryRouter, { initialEntries: ["/send"] }, createElement(Send)));
    await vi.advanceTimersByTimeAsync(BALANCE_TIMEOUT_MS - 100);
    expect(el.textContent).not.toContain("No tokens held");
    expect(errorText()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(errorText()).toMatch(/Loading some balances timed out/));
    expect(el.textContent).not.toContain("No tokens held");

    answer({ tokens: [] });
    await vi.waitFor(() => expect(errorText()).toBeUndefined());
    expect(el.textContent).toContain("No tokens held");
  });
});
