// @vitest-environment happy-dom
/**
 * The rune send page: watch-only accounts are refused up front, the
 * review shows what will be signed, one click signs once, an account
 * switch drops the review, and failures read as plain language.
 *
 * Renders the real page with the real `useWallet` hook. The wallet
 * store, indexer, PSBT builder and signer are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const RUNE_ID = "840000:3";
// BIP-86 test vector key, as a testnet Taproot address.
const RECIPIENT = "tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv";

const h = vi.hoisted(() => {
  const listeners = new Set<(changes: Record<string, unknown>) => void>();
  const area = {
    async get() {
      return {};
    },
    async set() {},
    async remove() {},
    onChanged: {
      addListener: (l: (changes: Record<string, unknown>) => void) => listeners.add(l),
      removeListener: (l: (changes: Record<string, unknown>) => void) => listeners.delete(l),
    },
  };
  (globalThis as any).chrome = { storage: { session: area, local: area } };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    account: "a" as string,
    kind: "turnkey" as "turnkey" | "watch",
    keystoreChanged: () => listeners.forEach((l) => l({ arch_wallet_keystore: {} })),
    runes: async (_address: string): Promise<unknown> => ({
      balances: [{ rune_id: "840000:3", spaced_name: "DOG•GO•TO•THE•MOON", amount: "100000", divisibility: 5, symbol: "D" }],
    }),
    signPsbt: vi.fn(async (_opts: { psbtHex: string }) => ({ signedPsbtHex: "00" })),
    broadcast: vi.fn(async () => "f".repeat(64)),
    build: vi.fn(async (params: { fromAddress: string; toAddress: string; amount: bigint }) => ({
      psbt: { toHex: () => "70736274", toBase64: () => "cHNidA==" },
      network: {},
      fromAddress: params.fromAddress,
      toAddress: params.toAddress,
      runeId: "840000:3",
      amount: params.amount,
      leftoverRune: 0n,
      recipientSats: 546,
      changeSats: 0,
      feeSats: 1234,
      feeRate: 2,
      inputCount: 2,
      runedInputCount: 1,
      btcInputCount: 1,
      runestoneScriptHex: "",
    })),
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
        activeAccountId: `acct-${h.account}`,
        accounts: [
          {
            id: `acct-${h.account}`,
            kind: h.kind,
            authMethod: "passkey",
            organizationId: h.kind === "watch" ? undefined : "org-1",
            label: `Wallet ${h.account}`,
            btcAddress:
              h.account === "a"
                ? "tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq47zagq"
                : "tb1pccz8l9zpa47k6vz9gphftsrumpw80rjt3nhnefat4symjhrsnmjs903hkq",
            archAddress: `Arch-${h.account}`,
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
    getBtcAddressRunes: (address: string) => h.runes(address),
  };
  return {
    ...(await importOriginal<typeof import("../../../utils/indexer")>()),
    getIndexer: async () => fakeIndexer,
  };
});

vi.mock("../../../utils/rune-psbt", () => ({
  buildUnsignedRunePsbt: (params: any) => h.build(params),
}));

vi.mock("../../../signers/Signer", () => ({
  signerForAccount: () => ({ signPsbt: (opts: { psbtHex: string }) => h.signPsbt(opts) }),
}));

vi.mock("../../../utils/btc-psbt", () => ({
  finalizeSignedPsbt: () => "rawtx",
}));

vi.mock("../../../utils/btc-broadcast", () => ({
  broadcastOrReconcile: () => h.broadcast(),
}));

vi.mock("../../../utils/notifications", () => ({
  buildExplorerUrl: () => "https://mempool.space/testnet4/tx/x",
  notifyTxBroadcast: async () => {},
}));

const { default: SendRune } = await import("../SendRune");

let root: Root | null = null;
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) break;
    await settle(10);
  }
}

async function renderPage(opts?: { waitForLoad?: boolean }) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  root.render(
    createElement(
      MemoryRouter,
      { initialEntries: [`/send-rune/${encodeURIComponent(RUNE_ID)}`] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/send-rune/:runeId", element: createElement(SendRune) }),
      ),
    ),
  );
  if (opts?.waitForLoad === false) {
    await waitFor(() => !!el.querySelector(".page-title"));
  } else {
    await waitFor(() => {
      const title = el.querySelector(".page-title")?.textContent;
      return !!title && title !== "Loading…";
    });
  }
  return el;
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as
    | HTMLButtonElement
    | undefined;

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function fillForm(el: HTMLElement) {
  type(el.querySelector("#send-rune-recipient") as HTMLInputElement, RECIPIENT);
  type(el.querySelector("#send-rune-amount") as HTMLInputElement, "1");
  await settle(10);
}

async function goToReview(el: HTMLElement) {
  await fillForm(el);
  button(el, "Review")!.click();
  await settle();
  expect(el.querySelector(".page-title")?.textContent).toBe("Review");
}

describe("SendRune", () => {
  beforeEach(() => {
    h.account = "a";
    h.kind = "turnkey";
    h.runes = async () => ({
      balances: [{ rune_id: RUNE_ID, spaced_name: "DOG•GO•TO•THE•MOON", amount: "100000", divisibility: 5, symbol: "D" }],
    });
    h.signPsbt.mockReset();
    h.signPsbt.mockImplementation(async () => ({ signedPsbtHex: "00" }));
    h.broadcast.mockReset();
    h.broadcast.mockImplementation(async () => "f".repeat(64));
    h.build.mockClear();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("tells a watch-only account it can't send and keeps Review disabled", async () => {
    h.kind = "watch";
    const el = await renderPage();
    expect(el.querySelector(".watch-only-notice")?.textContent).toContain("watch-only address");

    await fillForm(el);
    expect(button(el, "Review")!.disabled).toBe(true);
    expect(h.build).not.toHaveBeenCalled();
  });

  it("shows a real ellipsis while loading, not an escape sequence", async () => {
    h.runes = () => new Promise(() => {});
    const el = await renderPage({ waitForLoad: false });
    expect(el.querySelector(".page-title")?.textContent).toBe("Loading…");
    expect(el.textContent).not.toContain("\\u2026");
  });

  it("shows the fee in BTC once on the review screen", async () => {
    h.runes = async () => ({
      balances: [{ rune_id: RUNE_ID, spaced_name: "DOG", amount: "100000", divisibility: 5, symbol: "D" }],
    });
    const el = await renderPage();
    await goToReview(el);
    expect(el.textContent).toContain("1,234 sats (0.00001234 BTC)");
    expect(el.textContent).not.toContain("BTC BTC");
  });

  it("signs once when Sign is double-clicked", async () => {
    let release!: () => void;
    h.signPsbt.mockImplementation(
      () => new Promise((r) => (release = () => r({ signedPsbtHex: "00" }))),
    );
    const el = await renderPage();
    await goToReview(el);

    const sign = button(el, "Sign & Send")!;
    sign.click();
    sign.click();
    await settle(10);
    expect(h.signPsbt).toHaveBeenCalledTimes(1);

    release();
    await settle();
    expect(h.broadcast).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain("Rune transfer sent");
  });

  it("drops the review when the account changes", async () => {
    const el = await renderPage();
    await goToReview(el);

    h.account = "b";
    h.keystoreChanged();
    await settle();

    expect(el.querySelector(".page-title")?.textContent).not.toBe("Review");
    expect(button(el, "Sign & Send")).toBeUndefined();
    expect(h.signPsbt).not.toHaveBeenCalled();
  });

  it("says the session ended instead of showing the signer's internal error", async () => {
    h.signPsbt.mockImplementation(async () => {
      const err = new Error("No active Turnkey session for account acct-a. Unlock the wallet to open one.");
      err.name = "SessionLockedError";
      throw err;
    });
    const el = await renderPage();
    await goToReview(el);
    button(el, "Sign & Send")!.click();
    await settle();

    expect(el.textContent).toContain("Your signing session has ended");
    expect(el.textContent).not.toContain("acct-a");
  });

  it("doesn't show raw indexer text when the broadcast fails", async () => {
    h.broadcast.mockImplementation(async () => {
      throw new Error("Indexer POST /btc/tx 400 Bad Request: {\"code\":-26}");
    });
    const el = await renderPage();
    await goToReview(el);
    button(el, "Sign & Send")!.click();
    await settle();

    expect(el.textContent).toContain("didn't accept this transaction");
    expect(el.textContent).not.toContain("Indexer POST");
  });

  it("offers a retry when the balance fails to load", async () => {
    let fail = true;
    h.runes = async () => {
      if (fail) throw new Error("Indexer GET /btc/address/x/runes 500 Internal Server Error: boom");
      return {
        balances: [{ rune_id: RUNE_ID, spaced_name: "DOG", amount: "100000", divisibility: 5, symbol: "D" }],
      };
    };
    const el = await renderPage();
    expect(el.textContent).toContain("Couldn't load your rune balance");
    expect(el.textContent).not.toContain("Indexer GET");

    fail = false;
    button(el, "Try again")!.click();
    await settle();
    expect(el.querySelector(".page-title")?.textContent).toBe("Send DOG");
  });
});
