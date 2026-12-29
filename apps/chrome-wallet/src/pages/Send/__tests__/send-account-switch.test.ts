// @vitest-environment happy-dom
/**
 * Switching account or network from the header while the Send page is
 * past the asset picker. A review belongs to the account + network it
 * was built for (a BTC PSBT spends that account's UTXOs; an ARCH amount
 * was checked against that account's balance), so a switch must drop it
 * and go back to the form. A send already signing finishes for the
 * account it was sent from.
 *
 * Renders the real Send page; useWallet, the indexer, PSBT building and
 * the signer are faked so each test controls when they resolve.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import * as bitcoin from "bitcoinjs-lib";

const h = vi.hoisted(() => {
  (globalThis as any).chrome = {
    storage: {
      session: { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {}, removeListener() {} } },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {}, removeListener() {} } },
    },
  };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
  const deferred = <T,>(): Deferred<T> => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  return {
    deferred,
    wallet: null as any,
    builds: [] as Array<{ fromAddress: string; resolve: (v: unknown) => void }>,
    signs: [] as Array<{ accountId: string; psbtHex: string; resolve: (v: { signedPsbtHex: string }) => void }>,
    broadcasts: 0,
    /** What the last page saved for the next one. */
    parked: null as any,
  };
});

vi.mock("../../../hooks/useWallet", () => ({ useWallet: () => h.wallet }));
vi.mock("../../../hooks/useUsdPrices", () => ({ useUsdPrices: () => ({ btcUsd: null, shares: {}, loading: false, staleSince: null }) }));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../state/send-form-session", () => ({
  loadSendForm: async () => h.parked,
  saveSendForm: async (checkpoint: any) => void (h.parked = checkpoint),
  clearSendForm: async () => void (h.parked = null),
}));
vi.mock("../../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/indexer")>()),
  getIndexer: async () => ({
    getBtcFeeEstimates: async () => {
      throw new Error("no estimates in tests");
    },
    getAccountTokens: async () => ({ tokens: [] }),
  }),
}));
vi.mock("../../../utils/wallet-overview", () => ({
  fetchWalletOverview: async () => ({
    btc: { summary: { chain_stats: { funded_txo_sum: 1_000_000, spent_txo_sum: 0 } } },
    arch: { account: { lamports_balance: 5_000_000_000 } },
  }),
}));
vi.mock("../../../utils/enrich-token", () => ({ enrichIndexerTokens: async () => [] }));
vi.mock("../../../utils/btc-psbt", () => ({
  buildUnsignedPsbt: (args: { fromAddress: string; toAddress: string; amountSats: number; feeRate: number }) =>
    new Promise((resolve) => {
      h.builds.push({
        fromAddress: args.fromAddress,
        resolve: () =>
          resolve({
            psbt: { toHex: () => `psbt-from-${args.fromAddress}`, toBase64: () => "cHNidA==" },
            amountSats: args.amountSats,
            toAddress: args.toAddress,
            feeSats: 500,
            feeRate: args.feeRate,
            changeSats: 1000,
            inputCount: 1,
          }),
      });
    }),
  finalizeSignedPsbt: () => "deadbeef",
}));
vi.mock("../../../signers/Signer", () => ({
  signerForAccount: (account: { id: string }) => ({
    signPsbt: ({ psbtHex }: { psbtHex: string }) =>
      new Promise((resolve) => h.signs.push({ accountId: account.id, psbtHex, resolve })),
  }),
}));
vi.mock("../../../utils/btc-broadcast", () => ({
  broadcastOrReconcile: async () => {
    h.broadcasts++;
    return "a".repeat(64);
  },
}));
vi.mock("../../../utils/notifications", () => ({
  buildExplorerUrl: () => "",
  notifyTxBroadcast: async () => {},
  notifyTxFailed: async () => {},
}));
vi.mock("../../../utils/name-service", () => ({
  isArchName: () => false,
  isAnsEnabledForNetwork: () => true,
  resolveName: async (input: string) => ({ source: "address", address: input.trim() }),
}));

const { default: Send } = await import("../Send");

const taproot = (fill: number) =>
  bitcoin.address.toBech32(Buffer.alloc(32, fill), 1, "tb");

const ACCOUNT_A = {
  id: "acct-a",
  kind: "turnkey",
  authMethod: "passkey",
  label: "Wallet A",
  btcAddress: taproot(1),
  archAddress: "ArchAddrA",
  publicKeyHex: "",
  organizationId: "org-a",
  turnkeyResourceId: "acct-a",
};
const ACCOUNT_B = {
  ...ACCOUNT_A,
  id: "acct-b",
  label: "Wallet B",
  btcAddress: taproot(2),
  archAddress: "ArchAddrB",
  organizationId: "org-b",
  turnkeyResourceId: "acct-b",
};
const BTC_RECIPIENT = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";

let root: Root | null = null;
let el: HTMLDivElement;

function setWallet(account: typeof ACCOUNT_A, network: "testnet4" | "mainnet" = "testnet4") {
  h.wallet = {
    activeAccount: account,
    state: { network, recentRecipients: [] },
    addRecentRecipient: async () => {},
    removeRecentRecipient: async () => {},
  };
}

function render() {
  root!.render(
    createElement(MemoryRouter, { initialEntries: ["/send"] }, createElement(Send)),
  );
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function switchTo(account: typeof ACCOUNT_A, network: "testnet4" | "mainnet" = "testnet4") {
  setWallet(account, network);
  render();
  await tick();
}

function title() {
  return el.querySelector(".page-title")?.textContent ?? "";
}

function button(text: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
}

async function click(text: string) {
  const b = button(text);
  if (!b) throw new Error(`no "${text}" button; page is "${title()}"`);
  b.click();
  await tick();
}

async function type(id: string, value: string) {
  const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
}

/** Asset picker → BTC form → filled in → Review pressed. */
async function startBtcReview() {
  await click("Bitcoin");
  await type("send-recipient", BTC_RECIPIENT);
  await type("send-amount", "0.001");
  await click("Review");
}

beforeEach(async () => {
  h.builds.length = 0;
  h.signs.length = 0;
  h.broadcasts = 0;
  h.parked = null;
  setWallet(ACCOUNT_A);
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  render();
  await tick(50);
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
});

describe("Send: account / network switch", () => {
  it("drops a BTC review when the account switches, and goes back to the form", async () => {
    await startBtcReview();
    expect(h.builds).toHaveLength(1);
    h.builds[0]!.resolve(undefined);
    await tick();
    expect(title()).toBe("Review");
    expect(button("Confirm & Sign")).toBeDefined();

    await switchTo(ACCOUNT_B);

    expect(title()).toBe("Send Bitcoin");
    expect(button("Confirm & Sign")).toBeUndefined();
    expect(el.textContent).toContain("Account changed. Review again.");
    // The form is kept; Review builds a fresh PSBT from the new account.
    await click("Review");
    expect(h.builds.at(-1)!.fromAddress).toBe(ACCOUNT_B.btcAddress);
    expect(h.signs).toHaveLength(0);
  });

  it("drops a BTC review when the network switches", async () => {
    await startBtcReview();
    h.builds[0]!.resolve(undefined);
    await tick();
    expect(title()).toBe("Review");

    await switchTo(ACCOUNT_A, "mainnet");

    expect(title()).toBe("Send Bitcoin");
    expect(el.textContent).toContain("Network changed. Review again.");
    expect(button("Confirm & Sign")).toBeUndefined();
  });

  it("ignores a prepare that finishes after the switch", async () => {
    await startBtcReview();
    expect(h.builds).toHaveLength(1);

    await switchTo(ACCOUNT_B);
    h.builds[0]!.resolve(undefined);
    await tick();

    expect(title()).toBe("Send Bitcoin");
    expect(button("Confirm & Sign")).toBeUndefined();
    expect(button("Review")?.disabled).toBe(false);
  });

  it("drops an ARCH review when the account switches", async () => {
    await click("ARCH");
    await type("send-recipient", "ArchRecipient1111");
    await tick(400); // recipient resolution is debounced
    await type("send-amount", "1");
    await click("Review");
    expect(title()).toBe("Review");
    expect(el.textContent).toContain("Wallet A");

    await switchTo(ACCOUNT_B);

    expect(title()).toBe("Send ARCH");
    expect(el.textContent).toContain("Account changed. Review again.");
    expect(button("Confirm & Sign")).toBeUndefined();
  });

  it("lets a send already signing finish for the account it was sent from", async () => {
    await startBtcReview();
    h.builds[0]!.resolve(undefined);
    await tick();
    await click("Confirm & Sign");
    expect(h.signs).toHaveLength(1);
    expect(h.signs[0]!.accountId).toBe(ACCOUNT_A.id);

    await switchTo(ACCOUNT_B, "mainnet");
    // Still the in-flight review, still showing who signs it.
    expect(title()).toBe("Review");
    expect(el.textContent).toContain("Wallet A");

    h.signs[0]!.resolve({ signedPsbtHex: "00" });
    await tick();

    expect(h.broadcasts).toBe(1);
    expect(el.textContent).toContain("Transaction sent");
    // The explorer link is for the network the send went out on.
    const link = el.querySelector<HTMLAnchorElement>("a[href*='mempool.space']");
    expect(link?.href).toContain("/testnet4/tx/");
  });
});

describe("Send: the popup closes on the review", () => {
  /** The next popup starts over from what the last one saved. */
  async function reopen(ms = 50) {
    root!.unmount();
    root = createRoot(el);
    render();
    await tick(ms);
  }

  it("reviews a Bitcoin send again, with a fresh transaction", async () => {
    await startBtcReview();
    h.builds[0]!.resolve(undefined);
    await tick();
    expect(title()).toBe("Review");

    await reopen();
    expect(h.builds).toHaveLength(2);
    h.builds[1]!.resolve(undefined);
    await tick();
    expect(title()).toBe("Review");
    expect(el.textContent).toContain("0.001 BTC");
  });

  it("reviews an ARCH send again once its recipient is checked", async () => {
    await click("ARCH");
    await type("send-recipient", "ArchRecipient1111");
    await tick(400);
    await type("send-amount", "1");
    await click("Review");

    await reopen(500);
    expect(title()).toBe("Review");
    expect(el.textContent).toContain("ArchRecipient1111");
  });

  it("goes back to the form when the user had left the review", async () => {
    await startBtcReview();
    h.builds[0]!.resolve(undefined);
    await tick();
    el.querySelector<HTMLButtonElement>(".back-link")!.click();
    await tick();

    await reopen();
    expect(title()).toBe("Send Bitcoin");
    expect(h.builds).toHaveLength(1);
  });

  it("doesn't come back to the review of a send that may have gone out", async () => {
    await startBtcReview();
    h.builds[0]!.resolve(undefined);
    await tick();
    await click("Confirm & Sign");
    expect(h.signs).toHaveLength(1);

    await reopen();
    expect(title()).toBe("Send Bitcoin");
    expect(button("Confirm & Sign")).toBeUndefined();
  });
});
