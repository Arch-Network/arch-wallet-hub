// @vitest-environment happy-dom
/**
 * The Approve page around failures that must not look like success: a
 * connection that wasn't saved, a spend cap that refuses, a request the
 * wallet can't decode, and a service worker or passkey that hasn't answered.
 *
 * Renders the real page; the wallet, the indexer and the service worker's
 * answers are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { KeystoreLockedError, WrongPasswordError } from "../../../crypto/keystore-public";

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
    /** What the service worker answers about the site's spend caps. */
    preview: async (): Promise<any> => ({ ok: true }),
    authorize: async (_password?: string): Promise<any> => ({ ok: true }),
    connectAnswer: undefined as unknown,
    sent: [] as any[],
    wallet: null as any,
    signed: 0,
    closed: 0,
    workerRestarted: false,
    /** Runs while the signer is busy: the passkey prompt, or a failure. */
    signing: async (): Promise<void> => {},
    releaseAnswers: true,
  };
  (globalThis as any).chrome = {
    storage: { session: area(() => ({})), local: area(() => h.local) },
    runtime: {
      sendMessage: async (message: any, done?: (answer: unknown) => void) => {
        h.sent.push(message);
        if (message.type === "RELEASE_REQUEST" && !h.releaseAnswers) return new Promise(() => {});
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
    checkRequestSpend: () => h.preview(),
    authorizeRequest: (_requestId: string, _claimId: string, password?: string) => h.authorize(password),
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
      await h.signing();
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
const { setPasskeyWait } = await import("../../../session/passkey-wait");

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

async function open(
  type: string,
  payload?: unknown,
  { network = "testnet4", origin = ORIGIN }: { network?: "testnet4" | "mainnet"; origin?: string } = {},
) {
  h.request = { id: "req", type, origin, payload, createdAt: Date.now(), sourceTabId: 1 };
  h.wallet = {
    activeAccount: ACCOUNT,
    setNetwork: async () => {},
    state: {
      network,
      accounts: [ACCOUNT],
      activeAccountId: ACCOUNT.id,
      connectedSites: { [origin]: { origin, connectedAt: 0, accountId: ACCOUNT.id } },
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
  h.signing = async () => {};
  h.releaseAnswers = true;
  h.preview = async () => ({ ok: true });
  h.authorize = async () => ({ ok: true });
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
  const HASH = { messageHashHex: "ab".repeat(32) };
  const OVER = {
    ok: false,
    code: "CAP_EXCEEDED",
    asset: "arch",
    capAmount: "2000000000",
    recentAmount: "1500000000",
    requestedAmount: "1000000000",
  };
  const alertText = () => el.querySelector('[role="alert"].approve-risk')?.textContent ?? "";
  const password = () => el.querySelector<HTMLInputElement>("#spend-cap-password");
  const type = async (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(password(), text);
    password()!.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  };

  it("says how much is over it and where to change it, and offers no Approve", async () => {
    h.preview = async () => OVER;
    await open("SEND_TRANSFER", TRANSFER);

    expect(alertText()).toContain("This request is for 1 ARCH; 1.5 ARCH of the 2 ARCH cap was approved");
    expect(alertText()).toContain("Settings → Connected Sites");
    expect(password()).toBeNull();
    expect(button("Approve")!.disabled).toBe(true);
  });

  it.each([
    ["hasn't answered", () => new Promise(() => {}), ""],
    ["can't check", async () => { throw new Error("boom"); }, "Couldn't check this site's daily spend cap"],
    ["lost its record", async () => ({ ok: false, code: "RECENT_SPEND_UNKNOWN" }), "record of recent spending was damaged"],
  ])("offers no Approve while the worker %s", async (_name, preview, text) => {
    h.preview = preview;
    await open("SEND_TRANSFER", TRANSFER);
    expect(alertText()).toContain(text);
    expect(button("Approve")!.disabled).toBe(true);
  });

  it("shows a refusal that only came on approval, frees the request and signs nothing", async () => {
    h.authorize = async () => OVER;
    await open("SIGN_ARCH_MESSAGE_HASH", HASH);
    checkbox().click();
    await settle();
    button("Sign anyway")!.click();
    await settle();

    expect(alertText()).toContain("Over this site's daily ARCH spend cap");
    expect(h.signed).toBe(0);
    expect(sentTypes()).toEqual(["GET_PENDING_REQUEST", "CLAIM_REQUEST", "RELEASE_REQUEST"]);
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("asks for the password when the cap can't measure the request", async () => {
    const tried: Array<string | undefined> = [];
    h.preview = async () => ({ ok: false, code: "PASSWORD_REQUIRED", kind: "blind" });
    h.authorize = async (given) => {
      tried.push(given);
      if (given !== "right") throw new WrongPasswordError();
      return { ok: true };
    };
    await open("SIGN_ARCH_MESSAGE_HASH", HASH);
    checkbox().click();
    await settle();
    expect(alertText()).toContain("can't read what this signature authorizes");
    expect(button("Sign anyway")!.disabled).toBe(true);

    await type("wrong");
    button("Sign anyway")!.click();
    await settle();
    expect(el.textContent).toContain("Incorrect password");
    expect(password()!.value).toBe("");
    expect(h.signed).toBe(0);

    await type("right");
    button("Sign anyway")!.click();
    await settle();
    expect(tried).toEqual(["wrong", "right"]);
    expect(h.signed).toBe(1);
    expect(sentTypes()).toContain("APPROVE_REQUEST");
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

describe("blind signing on Arch Prime", () => {
  it.each([
    ["SIGN_ARCH_MESSAGE_HASH", { messageHashHex: "ab".repeat(32) }],
    ["SIGN_MESSAGE", { message: "ff00fe80" }],
    // A transaction hash passed off as a message.
    ["SIGN_MESSAGE", { message: Buffer.from("ab".repeat(32)).toString("hex") }],
  ] as const)("%s signs only after the risk is accepted", async (type, payload) => {
    await open(type, payload, { origin: "https://app.arch.network" });
    expect(el.textContent).toContain("the wallet can't read this request");
    expect(button("Approve")).toBeUndefined();
    expect(button("Sign anyway")!.disabled).toBe(true);

    checkbox().click();
    await settle();
    expect(button("Sign anyway")!.disabled).toBe(false);
  });

  it("still shows a readable message without a warning", async () => {
    await open("SIGN_MESSAGE", { message: Buffer.from("Sign in to Arch").toString("hex") }, { origin: "https://app.arch.network" });
    expect(checkbox()).toBeNull();
    expect(button("Approve")!.disabled).toBe(false);
  });

  it.each([
    "http://app.arch.network",
    "https://evil.arch.network",
    "https://arch.network",
    "https://app.arch.network:8443",
    "https://app.arch.network.evil.example",
    "https://dapp.example",
  ])("%s still has to accept the blind-signing risk", async (origin) => {
    await open("SIGN_ARCH_MESSAGE_HASH", { messageHashHex: "ab".repeat(32) }, { origin });
    expect(checkbox()).not.toBeNull();
    expect(button("Approve")).toBeUndefined();
    expect(button("Sign anyway")!.disabled).toBe(true);
  });
});

describe("while approving", () => {
  const HASH = { messageHashHex: "ab".repeat(32) };
  const approve = async () => {
    await open("SIGN_ARCH_MESSAGE_HASH", HASH);
    checkbox().click();
    await settle();
    button("Sign anyway")!.click();
    await settle();
  };

  it("says when it is waiting on the passkey, not just Processing", async () => {
    let answer!: () => void;
    h.signing = () => new Promise<void>((resolve) => (answer = resolve));
    await approve();
    expect(button("Processing...")).toBeDefined();

    setPasskeyWait({ focus() {}, cancel() {} });
    await settle();
    expect(el.textContent).toContain("Waiting for passkey approval. Check the passkey tab.");
    expect(button("Processing...")).toBeUndefined();

    setPasskeyWait(null);
    await settle();
    expect(el.textContent).not.toContain("Waiting for passkey approval");
    expect(button("Processing...")).toBeDefined();
    answer();
    await settle();
  });

  it("stops loading after a failure even if the release is never answered", async () => {
    h.releaseAnswers = false;
    h.signing = async () => {
      throw new Error("Passkey confirmation was cancelled.");
    };
    await approve();
    expect(sentTypes()).toContain("RELEASE_REQUEST");
    expect(el.textContent).toContain("Passkey confirmation was cancelled.");
    expect(button("Sign anyway")!.disabled).toBe(false);
  });
});
