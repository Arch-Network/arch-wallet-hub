// @vitest-environment happy-dom
/**
 * A failed token read on the Swap page is an unknown balance, not a zero
 * one: no "Bal 0", no "Insufficient", no faucet offer, and a retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {}, removeListener() {} } };
  (globalThis as any).chrome = { storage: { session: area, local: area }, runtime: {} };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return { wallet: null as any, tokens: async (): Promise<any> => ({ tokens: [] }) };
});

vi.mock("../../../hooks/useWallet", () => ({ useWallet: () => h.wallet }));
vi.mock("../../../hooks/useBtcUsdPrice", () => ({ useBtcUsdPrice: () => ({ price: null }) }));
vi.mock("../../../hooks/useArchOnboarding", () => ({
  useArchOnboarding: () => ({
    status: "ready", readiness: null, phase: null, error: null, isInitializing: false,
    faucet: { kind: "idle" }, faucetAvailable: true,
    initialize: async () => {}, requestFunds: async () => {}, refresh: async () => {},
  }),
}));
vi.mock("../useSwapQuote", () => ({
  useSwapQuote: () => ({ quote: null, isLoading: false, isRefreshing: false, error: null, refresh() {} }),
}));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/indexer")>()),
  getIndexer: async () => ({ getAccountTokens: () => h.tokens() }),
}));

const { default: Swap } = await import("../Swap");
const { HubIndexerError } = await import("../../../utils/hub-error");

const fail = async () => {
  throw new HubIndexerError("Indexer error 500", { status: 502, upstreamStatus: 500 });
};
const unseen = async () => {
  throw new HubIndexerError("Indexer error 404 Not Found", { status: 502, upstreamStatus: 404 });
};

let root: Root | null = null;
let el: HTMLDivElement;
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const balances = () => [...el.querySelectorAll(".swap-card-balance")].map((b) => b.textContent);
const alertText = () => el.querySelector('[role="alert"]')?.textContent;
const button = (text: string | RegExp) => [...el.querySelectorAll("button")].find((b) => b.textContent?.match(text));

async function enterAmount(value: string) {
  const input = el.querySelector<HTMLInputElement>("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}

beforeEach(async () => {
  h.wallet = {
    activeAccount: {
      id: "acct", kind: "turnkey", authMethod: "passkey", label: "Wallet",
      btcAddress: "tb1pswap", archAddress: "ArchSwap", publicKeyHex: "",
    },
    state: { network: "testnet4" },
  };
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
});

async function open() {
  root!.render(createElement(MemoryRouter, { initialEntries: ["/swap"] }, createElement(Swap)));
  await settle();
}

describe("Swap balances", () => {
  it("a failed read is unavailable, and Retry loads it", async () => {
    h.tokens = fail;
    await open();
    expect(balances()).toEqual(["Balance unavailable", "Balance unavailable"]);
    expect(alertText()).toMatch(/Couldn't load your token balances/);
    expect(el.textContent).not.toMatch(/faucet|test tokens/i);

    await enterAmount("1");
    expect(button(/^Balance unavailable$/)?.disabled).toBe(true);
    expect(el.textContent).not.toContain("Insufficient");

    h.tokens = async () => ({ tokens: [] });
    button(/^Retry$/)!.click();
    await settle();
    expect(balances().every((b) => b?.startsWith("Bal 0"))).toBe(true);
    expect(alertText()).toBeUndefined();
    expect(button(/^Insufficient/)).toBeDefined();
  });

  it("an account the indexer has never seen really holds 0", async () => {
    h.tokens = unseen;
    await open();
    expect(balances().every((b) => b?.startsWith("Bal 0"))).toBe(true);
    expect(alertText()).toBeUndefined();
  });

  it("says a balance is loading until the first answer", async () => {
    h.tokens = () => new Promise(() => {});
    await open();
    expect(balances()).toEqual(["Loading balance…", "Loading balance…"]);
    await enterAmount("1");
    expect(button(/^Loading balance…$/)?.disabled).toBe(true);
  });
});
