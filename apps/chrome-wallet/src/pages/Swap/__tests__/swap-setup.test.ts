// @vitest-environment happy-dom
/**
 * The first swap needs a one-time setup. The form keeps its place, a note
 * says what is missing, and the page's one main button does it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {}, removeListener() {} } };
  (globalThis as any).chrome = { storage: { session: area, local: area }, runtime: {} };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return { wallet: null as any, setup: null as any, calls: [] as string[] };
});

vi.mock("../../../hooks/useWallet", () => ({ useWallet: () => h.wallet }));
vi.mock("../../../hooks/useBtcUsdPrice", () => ({ useBtcUsdPrice: () => ({ price: null }) }));
vi.mock("../../../hooks/useArchOnboarding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../hooks/useArchOnboarding")>()),
  useArchOnboarding: () => ({
    readiness: null, phase: null, error: null, isInitializing: false,
    faucet: { kind: "idle" }, faucetAvailable: false,
    initialize: async () => void h.calls.push("initialize"),
    refresh: async () => void h.calls.push("refresh"),
    requestFunds: async () => {},
    ...h.setup,
  }),
}));
vi.mock("../useSwapQuote", () => ({
  useSwapQuote: () => ({
    quote: null, isLoading: false, isRefreshing: false, error: null, refresh() {},
  }),
}));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/indexer")>()),
  getIndexer: async () => ({ getAccountTokens: async () => ({ tokens: [] }) }),
}));

const { default: Swap } = await import("../Swap");
const { SubmitButton } = await import("../components/SubmitButton");

const READY = { eligible: true };
const missing = { eligibility: { eligible: false, reason: "missing" }, missingAtas: ["BTC"], isReady: false };
const tokensOnly = { eligibility: READY, missingAtas: ["BTC"], isReady: false };

let root: Root | null = null;
let el: HTMLDivElement;
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const main = () => el.querySelector<HTMLButtonElement>(".swap-submit")!;
const note = () => el.querySelector(".swap-setup");

async function open(setup: object, { network = "testnet4", kind = "local", authMethod = "seed" } = {}) {
  h.setup = setup;
  h.wallet = {
    activeAccount: { id: "a", kind, authMethod, label: "Wallet", btcAddress: "tb1pswap", archAddress: "ArchSwap", publicKeyHex: "" },
    state: { network },
  };
  root!.render(createElement(MemoryRouter, { initialEntries: ["/swap"] }, createElement(Swap)));
  await settle();
}

beforeEach(() => {
  h.calls = [];
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("setting up swaps", () => {
  it("keeps the form first, and sets up from the main button", async () => {
    await open({ status: "needs-onboarding", readiness: missing });
    const order = [...el.querySelectorAll(".swap-card, .swap-setup, .swap-submit")].map((n) => n.className.split(" ").pop());
    expect(order.indexOf("swap-setup")).toBe(order.length - 2);
    expect(note()!.textContent).toContain("One-time setup before your first swap");
    expect(main().textContent).toBe("Set up swaps");
    main().click();
    await settle();
    expect(h.calls).toEqual(["initialize"]);
  });

  it("says how many approvals are left", async () => {
    await open({ status: "needs-onboarding", readiness: missing });
    expect(note()!.textContent).toMatch(/twice/);
    await open({ status: "needs-onboarding", readiness: tokensOnly });
    expect(note()!.textContent).toMatch(/once/);
  });

  it("shows progress, and can't be started twice", async () => {
    await open({ status: "needs-onboarding", readiness: missing, isInitializing: true, phase: "verifying-account" });
    expect(note()!.textContent).toContain("step 3 of 6");
    expect(main().textContent).toBe("Setting up…");
    expect(main().disabled).toBe(true);
    // The last step checks again, which must not hide the progress.
    await open({ status: "probing", isInitializing: true, phase: null });
    expect(note()).not.toBeNull();
  });

  it("offers another try after a failure, with the reason", async () => {
    await open({ status: "error", readiness: missing, error: "Faucet is empty" });
    expect(note()!.textContent).toContain("Faucet is empty");
    expect(main().textContent).toBe("Try setup again");
  });

  it("checks again, and sets nothing up, when the account couldn't be read", async () => {
    await open({ status: "error", readiness: null, error: "Indexer unavailable" });
    expect(note()!.textContent).toContain("Couldn't check your Arch account");
    expect(main().textContent).toBe("Check again");
    main().click();
    await settle();
    expect(h.calls).toEqual(["refresh"]);
  });

  it("sends a mainnet account that doesn't exist yet to Arch Prime", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    await open({ status: "needs-onboarding", readiness: missing }, { network: "mainnet" });
    expect(main().textContent).toBe("Open Arch Prime");
    main().click();
    await settle();
    expect(opened).toHaveBeenCalledWith("https://app.arch.network", "_blank", "noopener,noreferrer");
    expect(h.calls).toEqual([]);
  });

  it("lets a failed quote be retried from the main button", async () => {
    const retry = vi.fn();
    const validation = { kind: "quote-failed", message: "timeout" } as const;
    root!.render(createElement(SubmitButton, { validation, isSubmitting: false, onSubmit: retry }));
    await settle();
    expect(main().textContent).toBe("Retry quote");
    main().click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("stays out of the way once set up, and for a watch-only wallet", async () => {
    await open({ status: "ready", readiness: { ...tokensOnly, missingAtas: [], isReady: true } });
    expect(note()).toBeNull();
    await open({ status: "needs-onboarding", readiness: missing }, { kind: "watch" });
    expect(note()).toBeNull();
    expect(main().disabled).toBe(true);
  });
});
