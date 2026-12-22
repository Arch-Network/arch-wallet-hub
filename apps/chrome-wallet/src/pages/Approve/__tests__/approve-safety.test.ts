// @vitest-environment happy-dom
/**
 * The Approve page around three failures that must not look like
 * success: a connection that wasn't saved, a spend cap that can't be
 * checked, and a request the wallet can't decode.
 *
 * Renders the real page and the real spend tracker; the wallet, the
 * indexer and the service worker's answers are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { KeystoreLockedError } from "../../../crypto/keystore-public";

const h = vi.hoisted(() => {
  const area = (data: () => Record<string, unknown>) => ({
    get: async (keys: string | string[] | null) =>
      Object.fromEntries(Object.entries(data()).filter(([key]) => keys === null || [keys].flat().includes(key))),
    set: async (items: Record<string, unknown>) => void Object.assign(data(), items),
    remove: async () => {},
    onChanged: { addListener() {}, removeListener() {} },
  });
  const h = {
    local: {} as Record<string, unknown>,
    request: null as any,
    permissions: null as any,
    connectAnswer: undefined as unknown,
    sent: [] as any[],
    wallet: null as any,
    signed: 0,
    closed: 0,
    workerRestarted: false,
  };
  (globalThis as any).chrome = {
    storage: { session: area(() => ({})), local: area(() => h.local) },
    runtime: {
      sendMessage: async (message: any, done?: (answer: unknown) => void) => {
        h.sent.push(message);
        const answer =
          message.type === "GET_PENDING_REQUEST" ? h.request
          : message.type === "APPROVE_CONNECT" ? h.connectAnswer
          : { ok: true };
        done?.(answer);
        return answer;
      },
    },
  };
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return h;
});

vi.mock("../../../hooks/useWallet", () => ({ useWallet: () => h.wallet }));
vi.mock("../../../hooks/useBtcUsdPrice", () => ({ useBtcUsdPrice: () => ({ price: null }) }));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../state/wallet-store", () => ({
  walletStore: {
    getSitePermissions: async () => h.permissions,
    isSiteConnected: async () => true,
    getState: async () => h.wallet.state,
    requireUnlockedState: async () => {
      if (h.workerRestarted) throw new KeystoreLockedError();
      return h.wallet.state;
    },
    getInstallId: async () => "install",
  },
}));
vi.mock("../../../utils/indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/indexer")>()),
  getIndexer: async () => {
    throw new Error("no indexer in tests");
  },
}));
vi.mock("../../../signers/Signer", () => ({
  signerForAccount: () => ({
    signArchMessageHash: async () => {
      h.signed++;
      return { signature64Hex: "ab".repeat(64) };
    },
  }),
}));
vi.mock("../../../utils/wallet-autoclose", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/wallet-autoclose")>()),
  closeThisExtensionWindow: async () => void h.closed++,
}));

const { default: Approve } = await import("../Approve");

const ORIGIN = "https://dapp.example";
const ACCOUNT = {
  id: "acct",
  kind: "local",
  authMethod: "seed",
  label: "Wallet A",
  btcAddress: "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m",
  publicKeyHex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  archAddress: "11111111111111111111111111111111",
};

let root: Root | null = null;
let el: HTMLDivElement;
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const button = (name: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) as HTMLButtonElement | undefined;
const checkbox = () => el.querySelector<HTMLInputElement>('[aria-label="Blind signing warning"] input')!;
const sentTypes = () => h.sent.map((m) => m.type);

async function open(type: string, payload?: unknown, network: "testnet4" | "mainnet" = "testnet4") {
  h.request = { id: "req", type, origin: ORIGIN, payload, createdAt: Date.now(), sourceTabId: 1 };
  h.wallet = {
    activeAccount: ACCOUNT,
    setNetwork: async () => {},
    state: {
      network,
      accounts: [ACCOUNT],
      activeAccountId: ACCOUNT.id,
      connectedSites: { [ORIGIN]: { origin: ORIGIN, connectedAt: 0, accountId: ACCOUNT.id } },
    },
  };
  render();
  await settle();
}

function render() {
  root!.render(
    createElement(
      MemoryRouter,
      { initialEntries: ["/approve/req"] },
      createElement(Routes, null, createElement(Route, { path: "/approve/:requestId", element: createElement(Approve) })),
    ),
  );
}

beforeEach(() => {
  h.local = {};
  h.sent = [];
  h.signed = 0;
  h.closed = 0;
  h.workerRestarted = false;
  h.permissions = { readState: true, signMessage: false, sendTransfer: false, signPsbt: false };
  vi.stubGlobal("fetch", async () => {
    throw new Error("network disabled in tests");
  });
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("connecting a site", () => {
  it("shows Approved once the connection is saved", async () => {
    h.connectAnswer = { ok: true };
    await open("CONNECT");
    button("Approve")!.click();
    await settle();

    expect(el.textContent).toContain("Approved");
    expect(sentTypes()).not.toContain("APPROVE_REQUEST");
  });

  it.each([
    ["is refused", { ok: false, error: "Wallet is locked" }, "Wallet is locked"],
    ["gets no answer", undefined, "The wallet didn't confirm the connection"],
  ])("never shows Approved when the save %s", async (_name, answer, reason) => {
    h.connectAnswer = answer;
    await open("CONNECT");
    button("Approve")!.click();
    await settle();

    const alert = el.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Couldn't connect this site");
    expect(alert.textContent).toContain(reason);
    expect(el.textContent).not.toContain("Approved");
    expect(button("Approve")).toBeUndefined();

    button("Close")!.click();
    expect(h.closed).toBe(1);
  });
});

describe("approving after the service worker restarted, before this page noticed", () => {
  it.each(["CONNECT", "SEND_TRANSFER"])("%s says the wallet is locked and leaves the request alone", async (type) => {
    await open(type, { to: ACCOUNT.archAddress, lamports: "1000" });
    h.workerRestarted = true;
    h.sent = [];
    button("Approve")!.click();
    await settle();

    expect(el.textContent).toContain("The wallet is locked.");
    expect(sentTypes()).toEqual([]);
  });
});

describe("a site's daily spend cap", () => {
  const TRANSFER = { to: ACCOUNT.archAddress, lamports: "1000" };
  const alertText = () => el.querySelector(".approve-risk-danger")?.textContent ?? "";

  it("blocks the transfer when the spend log is corrupted", async () => {
    h.permissions.spendingLimitSatsPerDay = 1_000_000;
    h.local.arch_wallet_spend_log = "garbage";
    await open("SEND_TRANSFER", TRANSFER);

    expect(alertText()).toContain("record of recent spending was damaged");
    expect(button("Approve")!.disabled).toBe(true);
  });

  it("blocks the transfer when the site's permissions can't be read", async () => {
    h.permissions = null;
    await open("SEND_TRANSFER", TRANSFER);

    expect(alertText()).toContain("Couldn't check this site's daily spend cap");
    expect(button("Approve")!.disabled).toBe(true);
  });

  it("a corrupted log doesn't affect a site with no cap", async () => {
    h.local.arch_wallet_spend_log = "garbage";
    await open("SEND_TRANSFER", TRANSFER);

    expect(alertText()).toBe("");
  });
});

describe("blind signing", () => {
  const HASH = { messageHashHex: "ab".repeat(32) };

  it("signs a transaction hash only after the risk is accepted", async () => {
    await open("SIGN_ARCH_MESSAGE_HASH", HASH);
    expect(el.textContent).toContain("the wallet can't read this request");
    expect(el.textContent).toContain("Testnet");
    expect(button("Approve")).toBeUndefined();
    expect(button("Sign anyway")!.disabled).toBe(true);

    button("Sign anyway")!.click();
    await settle();
    expect(h.signed).toBe(0);

    checkbox().click();
    await settle();
    button("Sign anyway")!.click();
    await settle();
    expect(h.signed).toBe(1);
    expect(sentTypes()).toContain("APPROVE_REQUEST");
  });

  it("asks again when the network changes, and names mainnet", async () => {
    await open("SIGN_ARCH_MESSAGE_HASH", HASH);
    checkbox().click();
    await settle();

    h.wallet = { ...h.wallet, state: { ...h.wallet.state, network: "mainnet" } };
    render();
    await settle();

    expect(el.textContent).toContain("Mainnet (real funds)");
    expect(checkbox().checked).toBe(false);
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("covers raw bytes but not a readable message", async () => {
    await open("SIGN_MESSAGE", { message: "ff00fe80" });
    expect(checkbox()).not.toBeNull();
    expect(button("Sign anyway")!.disabled).toBe(true);

    root!.unmount();
    root = createRoot(el);
    await open("SIGN_MESSAGE", { message: Buffer.from("Sign in to Example").toString("hex") });
    expect(checkbox()).toBeNull();
    expect(button("Approve")!.disabled).toBe(false);
  });
});
