// @vitest-environment happy-dom
/**
 * The Collectibles page: a watch-only account can look at a collectible
 * but its Send button is disabled, and a failed load is never shown as
 * "No collectibles yet".
 *
 * Renders the real page with the real `useWallet` hook; the wallet
 * store and indexer are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const area = {
    async get() {
      return {};
    },
    async set() {},
    async remove() {},
    onChanged: { addListener() {}, removeListener() {} },
  };
  (globalThis as any).chrome = { storage: { session: area, local: area } };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    kind: "turnkey" as "turnkey" | "watch",
    inscriptions: async (_address: string): Promise<unknown> => ({ inscriptions: [] }),
    tokens: async (_address: string): Promise<unknown> => ({ tokens: [] }),
  };
});

vi.mock("../../../state/wallet-store", async () => {
  const { DEFAULT_STATE } = await import("../../../state/types");
  return {
    walletStore: {
      getState: async () => ({
        ...DEFAULT_STATE,
        initialized: true,
        locked: false,
        network: "testnet4",
        activeAccountId: "acct-a",
        accounts: [
          {
            id: "acct-a",
            kind: h.kind,
            authMethod: "passkey",
            label: "Wallet a",
            btcAddress: "tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq47zagq",
            archAddress: "Arch-a",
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

vi.mock("../../../utils/indexer", async (importOriginal) => {
  const fakeIndexer = {
    getBtcAddressInscriptions: (address: string) => h.inscriptions(address),
    getAccountTokens: (address: string) => h.tokens(address),
  };
  return {
    ...(await importOriginal<typeof import("../../../utils/indexer")>()),
    getIndexer: async () => fakeIndexer,
  };
});

vi.mock("../../../components/InscriptionThumb", () => ({
  InscriptionThumb: () => null,
}));

const { default: Collectibles } = await import("../Collectibles");

let root: Root | null = null;
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

async function renderPage() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  root.render(createElement(MemoryRouter, null, createElement(Collectibles)));
  await settle();
  return el;
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as
    | HTMLButtonElement
    | undefined;

const ONE_INSCRIPTION = {
  inscriptions: [
    { id: `${"a".repeat(64)}i0`, number: 7, content_type: "text/plain", satpoint: `${"b".repeat(64)}:0:0` },
  ],
};

describe("Collectibles", () => {
  beforeEach(() => {
    h.kind = "turnkey";
    h.inscriptions = async () => ONE_INSCRIPTION;
    h.tokens = async () => ({ tokens: [] });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("disables Send on an inscription for a watch-only account", async () => {
    h.kind = "watch";
    const el = await renderPage();
    button(el, "Inscription #7")!.click();
    await settle(10);

    expect(button(el, "Send")!.disabled).toBe(true);
    expect(el.textContent).toContain("Watch-only wallet");
  });

  it("keeps Send enabled for a signing account", async () => {
    const el = await renderPage();
    button(el, "Inscription #7")!.click();
    await settle(10);

    expect(button(el, "Send")!.disabled).toBe(false);
    expect(el.textContent).not.toContain("Watch-only wallet");
  });

  it("doesn't call a failed load empty, and loads again on Try again", async () => {
    let fail = true;
    h.inscriptions = async () => {
      if (fail) throw new Error("Indexer error 503 Service Unavailable");
      return ONE_INSCRIPTION;
    };
    h.tokens = async () => {
      if (fail) throw new Error("Indexer error 503 Service Unavailable");
      return { tokens: [] };
    };
    const el = await renderPage();
    expect(el.textContent).toContain("Failed to load collectibles.");
    expect(el.textContent).not.toContain("No collectibles yet");

    fail = false;
    button(el, "Try again")!.click();
    await settle();
    expect(el.textContent).not.toContain("Failed to load");
    expect(button(el, "Inscription #7")).toBeDefined();
  });

  it("doesn't call the gallery empty when only one source failed", async () => {
    h.inscriptions = async () => {
      throw new Error("Indexer error 503 Service Unavailable");
    };
    const el = await renderPage();
    expect(el.textContent).toContain("Some collectibles could not be loaded.");
    expect(el.textContent).not.toContain("No collectibles yet");
    expect(button(el, "Try again")).toBeDefined();
  });

  it("still says empty when every read succeeded with nothing", async () => {
    h.inscriptions = async () => ({ inscriptions: [] });
    const el = await renderPage();
    expect(el.textContent).toContain("No collectibles yet");
    expect(button(el, "Try again")).toBeUndefined();
  });
});
