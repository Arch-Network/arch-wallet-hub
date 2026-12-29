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
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import * as bitcoin from "bitcoinjs-lib";
import { type Instruction, SanitizedMessageUtil, SystemInstruction } from "@arch-network/arch-sdk";
import bs58 from "bs58";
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
    indexer: null as any,
    navigate: (_to: string): void => {},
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
    if (h.indexer) return h.indexer;
    throw new Error("no indexer in tests");
  },
}));
vi.mock("../../../signers/Signer", () => ({
  signerForAccount: () => ({
    signPsbt: async ({ psbtHex }: { psbtHex: string }) => {
      h.signed++;
      return { signedPsbtHex: psbtHex };
    },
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
  archAddress: bs58.encode(new Uint8Array(32).fill(7)),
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

function Navigator() {
  h.navigate = useNavigate();
  return null;
}

function render() {
  root!.render(
    createElement(
      MemoryRouter,
      { initialEntries: ["/approve/req"] },
      createElement(Navigator),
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
  h.indexer = null;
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

  it("says the wallet will switch, only while another account is chosen", async () => {
    await open("CONNECT");
    const other = { ...ACCOUNT, id: "other", label: "Savings" };
    h.wallet = { ...h.wallet, state: { ...h.wallet.state, accounts: [ACCOUNT, other] } };
    render();
    await settle();
    const choose = async (id: string) => {
      const select = el.querySelector("select")!;
      select.value = id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    expect(el.textContent).not.toContain("will switch");

    await choose("other");
    expect(el.textContent).toContain("Your wallet will switch to Savings.");

    await choose(ACCOUNT.id);
    expect(el.textContent).not.toContain("will switch");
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

const ME = bs58.decode(ACCOUNT.archAddress);
const FRIEND = new Uint8Array(32).fill(8);
const unknown = {
  program_id: new Uint8Array(32).fill(9),
  accounts: [{ pubkey: ME, is_signer: true, is_writable: true }],
  data: Uint8Array.of(1),
};
const payloadBy = (payer: Uint8Array, ...instructions: Instruction[]) => {
  const message = SanitizedMessageUtil.createSanitizedMessage(instructions, payer, new Uint8Array(32).fill(0xbb));
  if (typeof message === "string") throw new Error(message);
  return {
    messageHashHex: new TextDecoder().decode(SanitizedMessageUtil.hash(message)),
    messageHex: Buffer.from(SanitizedMessageUtil.serialize(message)).toString("hex"),
  };
};
const payloadOf = (...instructions: Instruction[]) => payloadBy(ME, ...instructions);
const send = SystemInstruction.transfer(ME, FRIEND, 2_500_000_000n);
/** What the network says when asked for the transaction's block. */
const network = (reply: () => unknown) =>
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    expect(JSON.parse(init.body)).toMatchObject({ method: "get_block", params: "bb".repeat(32) });
    return { json: async () => reply() };
  });
const found = () => ({ result: {} });
const missing = () => ({ error: { code: 404, message: "NOT FOUND" } });
const anyWarning = () => el.querySelector('[aria-label$="igning warning"]');

describe("previewing an Arch transaction", () => {
  it("shows who signs and who else pays the fee in full", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadBy(FRIEND, send));
    expect(el.querySelector(".approve-signer")!.textContent).toContain(ACCOUNT.archAddress);
    expect(el.textContent).toContain(`Paid by ${bs58.encode(FRIEND)}`);
  });

  it("shows a fully read transaction and signs it with one click", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send));
    expect(el.querySelector(".tx-step")!.textContent).toContain("Send ARCH\u22122.5 ARCH");
    expect(el.textContent).toContain(bs58.encode(FRIEND));
    expect(anyWarning()).toBeNull();
    button("Approve")!.click();
    await settle();
    expect(h.signed).toBe(1);
  });

  it("refuses a transaction that isn't the one behind the hash", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", { ...payloadOf(send), messageHashHex: "ab".repeat(32) });
    expect(el.textContent).toContain("doesn't match the hash to sign");
    expect(el.querySelector(".tx-step")).toBeNull();
    for (const name of ["Approve", "Sign anyway"]) expect(button(name)?.disabled ?? true).toBe(true);
  });

  it("still warns when any step can't be read", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send, unknown));
    expect(el.textContent).toContain("The wallet can't read all of this transaction");
    expect(el.querySelectorAll(".tx-step")).toHaveLength(2);
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("asks before giving away control, even though it can read it", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(SystemInstruction.assign(ME, FRIEND)));
    expect(el.textContent).toContain("This gives away your funds, or control of them");
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it.each([
    ["Testnet doesn't have its block", missing],
    ["Testnet can't be asked", () => { throw new Error("offline"); }],
  ])("warns that it may be a Mainnet transaction when %s", async (_name, reply) => {
    network(reply);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send));
    expect(el.textContent).toContain("This may be a Mainnet transaction");
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  /** Arch Prime's own way of sending: the first step moves on a nonce account, whose value stands in for a block. */
  const NONCE_ACCOUNT = new Uint8Array(32).fill(0x2a);
  const advance: Instruction = {
    program_id: new Uint8Array(32),
    accounts: [
      { pubkey: NONCE_ACCOUNT, is_signer: false, is_writable: true },
      { pubkey: ME, is_signer: true, is_writable: false },
    ],
    data: Uint8Array.of(9, 0, 0, 0),
  };
  const nonceNetwork = (stored: number) =>
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      expect(JSON.parse(init.body)).toMatchObject({ method: "read_account_info", params: Array.from(NONCE_ACCOUNT) });
      const data = [1, 0, 0, 0, ...ME, ...Array.from({ length: 32 }, () => stored)];
      return { json: async () => ({ result: { owner: Array.from({ length: 32 }, () => 0), data } }) };
    });

  it("signs a transaction that runs under a nonce with one click, showing only what it does", async () => {
    nonceNetwork(0xbb);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(advance, send));
    expect(el.querySelectorAll(".tx-step")).toHaveLength(1);
    expect(anyWarning()).toBeNull();
    expect(el.textContent).toContain("The transaction is only valid here.");
    button("Approve")!.click();
    await settle();
    expect(h.signed).toBe(1);
  });

  it("warns that it may be a Mainnet transaction when Testnet's nonce is another", async () => {
    nonceNetwork(0xcc);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(advance, send));
    expect(el.textContent).toContain("This may be a Mainnet transaction");
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("says a transaction it can't read may be for Mainnet, unless Testnet has its block", async () => {
    network(missing);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send, unknown));
    expect(anyWarning()!.textContent).toContain("may also be valid on Mainnet");
    root!.unmount();
    root = createRoot(el);
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send, unknown));
    expect(anyWarning()!.textContent).not.toContain("Mainnet");
  });

  it("waits for Testnet's answer, and doesn't make Mainnet wait", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send));
    expect(anyWarning()).toBeNull();
    expect(button("Approve")!.disabled).toBe(true);

    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send), { network: "mainnet" });
    expect(button("Approve")!.disabled).toBe(false);
  });
});

describe("Arch Prime's blind-signing exemption", () => {
  const BLIND = [
    ["SIGN_ARCH_MESSAGE_HASH", { messageHashHex: "ab".repeat(32) }],
    ["SIGN_MESSAGE", { message: "ff00fe80" }],
  ] as const;

  it.each(BLIND)("%s from https://app.arch.network shows no warning, box or Sign anyway", async (type, payload) => {
    await open(type, payload, { origin: "https://app.arch.network" });
    expect(el.querySelector('[aria-label="Blind signing warning"]')).toBeNull();
    expect(el.textContent).not.toContain("the wallet can't read this request");
    expect(button("Sign anyway")).toBeUndefined();
    expect(button("Approve")!.disabled).toBe(false);
  });

  it("signs for Arch Prime with one click", async () => {
    await open("SIGN_ARCH_MESSAGE_HASH", { messageHashHex: "ab".repeat(32) }, { origin: "https://app.arch.network" });
    button("Approve")!.click();
    await settle();
    expect(h.signed).toBe(1);
    expect(sentTypes()).toContain("APPROVE_REQUEST");
  });

  const PRIME = { origin: "https://app.arch.network" };
  it.each([
    ["has a step the wallet can't read", () => payloadOf(send, unknown), "can't read all of this transaction"],
    ["gives away control", () => payloadOf(SystemInstruction.assign(ME, FRIEND)), "This gives away your funds, or control of them"],
  ])("doesn't cover a transaction it sent along that %s", async (_name, payload, warning) => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payload(), PRIME);
    expect(el.textContent).toContain(warning);
    expect(button("Approve")).toBeUndefined();
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("doesn't cover a transaction that may be for Mainnet, and waits for Testnet's answer", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send), PRIME);
    expect(button("Approve")!.disabled).toBe(true);
    root!.unmount();
    root = createRoot(el);
    network(missing);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send), PRIME);
    expect(el.textContent).toContain("This may be a Mainnet transaction");
    expect(button("Sign anyway")!.disabled).toBe(true);
  });

  it("isn't needed for a fully read transaction", async () => {
    network(found);
    await open("SIGN_ARCH_MESSAGE_HASH", payloadOf(send), PRIME);
    expect(anyWarning()).toBeNull();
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
    expect(el.textContent).toContain("Waiting for passkey approval. Check the passkey window.");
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

describe("inscriptions and runes on signed PSBT inputs", () => {
  const TXID = "cd".repeat(32);
  const network = bitcoin.networks.testnet;
  const psbt = new bitcoin.Psbt({ network });
  psbt.addInput({
    hash: TXID,
    index: 0,
    witnessUtxo: { script: bitcoin.address.toOutputScript(ACCOUNT.btcAddress, network), value: 100_000n },
  });
  psbt.addOutput({ address: bitcoin.address.toBech32(new Uint8Array(20).fill(1), 0, network.bech32), value: 5_000n });
  psbt.addOutput({ address: ACCOUNT.btcAddress, value: 94_000n });
  const payload = { psbt: psbt.toHex() };
  const plain = { txid: TXID, vout: 0, value: 100_000 };
  const holding = { ...plain, inscriptions: [{ id: "ee11i0" }], runes: [{ rune_id: "840000:3", amount: "250" }] };
  const serve = (utxos: () => Promise<unknown>) => {
    h.indexer = {
      getBtcAddressUtxos: utxos,
      getBtcAddressSummary: async () => ({ spendable_value: 0, protected_value: 0 }),
      getBtcAddressRunes: async () => ({ balances: [{ rune_id: "840000:3", spaced_name: "DOG", amount: "250", divisibility: 2 }] }),
    };
  };
  const notice = () => el.querySelector('[aria-label="Inscriptions and runes in this transaction"]');
  const ack = () => notice()!.querySelector("input")!;
  const approve = () => el.querySelector<HTMLButtonElement>(".approve-footer .btn-primary")!;

  it("approves plain inputs without asking", async () => {
    serve(async () => [plain]);
    await open("SIGN_PSBT", payload);
    expect(notice()).toBeNull();
    expect(approve().disabled).toBe(false);
  });

  it("lists the assets and signs only after they are acknowledged", async () => {
    serve(async () => [holding]);
    await open("SIGN_PSBT", payload);
    expect(notice()!.textContent).toContain("Inscription ee11i0");
    expect(notice()!.textContent).toContain("2.5 DOG");
    expect(approve().disabled).toBe(true);

    ack().click();
    await settle();
    expect(approve().disabled).toBe(false);
    approve().click();
    await settle();
    expect(h.signed).toBe(1);
    expect(sentTypes()).toContain("APPROVE_REQUEST");
  });

  it("asks again for another request", async () => {
    serve(async () => [holding]);
    await open("SIGN_PSBT", payload);
    ack().click();
    await settle();
    h.request = { ...h.request, id: "req2" };
    h.navigate("/approve/req2");
    await settle();
    expect(ack().checked).toBe(false);
    expect(approve().disabled).toBe(true);
  });

  it("asks again for another account", async () => {
    serve(async () => [holding]);
    await open("SIGN_PSBT", payload);
    ack().click();
    await settle();
    const other = { ...ACCOUNT, id: "other", label: "Wallet B" };
    h.wallet = {
      ...h.wallet,
      activeAccount: other,
      state: {
        ...h.wallet.state,
        accounts: [ACCOUNT, other],
        activeAccountId: other.id,
        connectedSites: { [ORIGIN]: { origin: ORIGIN, connectedAt: 0, accountId: other.id } },
      },
    };
    render();
    await settle();
    expect(ack().checked).toBe(false);
    expect(approve().disabled).toBe(true);
  });

  it.each([
    ["the outputs can't be fetched", async () => Promise.reject(new Error("Indexer unavailable."))],
    ["the response isn't a list", async () => ({})],
    ["the asset data is missing", async () => [plain], { spendable_value: 99_000, protected_value: 1_000 }],
    ["the asset data is malformed", async () => [{ ...plain, runes: [{ rune_id: "1:1", amount: 5 }] }]],
  ])("refuses when %s", async (_name, utxos: () => Promise<unknown>, summary?: object) => {
    serve(utxos);
    if (summary) h.indexer.getBtcAddressSummary = async () => summary;
    await open("SIGN_PSBT", payload);
    expect(el.textContent).toContain("Refusing to sign.");
    expect(approve().disabled).toBe(true);
  });
});
