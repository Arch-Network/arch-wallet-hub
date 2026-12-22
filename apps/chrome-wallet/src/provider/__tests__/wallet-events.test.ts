import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://dapp.example";
const ACCOUNT = { address: "tb1pexample", publicKey: "02aa", archAddress: "arch-a", kind: "turnkey" };

let listeners: Array<(e: unknown) => void>;
let page: { postMessage: (data: any) => void } & Record<string, unknown>;

/** Every request the page posts is answered with this. */
const reply = { data: { ...ACCOUNT, network: "testnet4" } };

function deliver(message: object, from: { source?: unknown; origin?: string } = {}) {
  const event = { source: page, origin: ORIGIN, ...from, data: message };
  for (const listener of [...listeners]) listener(event);
}

const push = (event: string, data?: unknown) =>
  deliver({ channel: "arch-wallet-provider", direction: "to-page", event, data });

async function loadProviders() {
  vi.resetModules();
  const { archProvider } = await import("../arch-provider");
  const { bitcoinProvider } = await import("../bitcoin-provider");
  const { buildWalletStandardAdapter } = await import("../wallet-standard");
  const standard = buildWalletStandardAdapter({ arch: archProvider, bitcoin: bitcoinProvider });
  return { arch: archProvider, bitcoin: bitcoinProvider, standard: standard as any };
}

/** Each event a provider emits, in order. */
function record(provider: { on(e: string, cb: (...args: unknown[]) => void): void }, events: string[]) {
  const seen: unknown[][] = [];
  for (const event of events) provider.on(event, (...args) => seen.push([event, ...args]));
  return seen;
}

const ARCH_EVENTS = ["connect", "disconnect", "lock", "unlock", "networkChanged", "accountChanged"];

beforeEach(() => {
  listeners = [];
  page = {
    location: { origin: ORIGIN },
    addEventListener: (_type: string, cb: (e: unknown) => void) => listeners.push(cb),
    removeEventListener: (_type: string, cb: unknown) => {
      listeners = listeners.filter((l) => l !== cb);
    },
    postMessage: (message: any) => {
      const id = message.payload.id;
      queueMicrotask(() =>
        deliver({
          channel: "arch-wallet-provider",
          direction: "to-page",
          id,
          response: { success: true, data: reply.data },
        }),
      );
    },
  };
  vi.stubGlobal("window", page);
});
afterEach(() => vi.unstubAllGlobals());

describe("wallet events on the page", () => {
  it("reach window.arch and window.bitcoinArch in their own shapes", async () => {
    const { arch, bitcoin } = await loadProviders();
    const onArch = record(arch, ARCH_EVENTS);
    const onBitcoin = record(bitcoin, ["lock", "accountsChanged"]);

    push("lock");
    push("unlock");
    push("networkChanged", "mainnet");
    push("accountChanged", ACCOUNT);
    push("accountChanged", null);

    expect(onArch).toEqual([
      ["lock", undefined],
      ["unlock", undefined],
      ["networkChanged", "mainnet"],
      ["accountChanged", ACCOUNT],
      ["accountChanged", null],
    ]);
    expect(onBitcoin).toEqual([
      ["lock", undefined],
      ["accountsChanged", [ACCOUNT.address]],
      ["accountsChanged", []],
    ]);
  });

  it("are ignored from another window, origin, channel or direction", async () => {
    const { arch } = await loadProviders();
    const seen = record(arch, ARCH_EVENTS);
    const event = { channel: "arch-wallet-provider", direction: "to-page", event: "lock" };

    deliver(event, { source: {} });
    deliver(event, { origin: "https://evil.example" });
    deliver({ ...event, channel: "other" });
    deliver({ ...event, direction: "to-extension" });

    expect(seen).toEqual([]);
  });

  it("disconnect once, whether the page or the wallet ended the connection", async () => {
    const { arch } = await loadProviders();
    const seen = record(arch, ["disconnect"]);

    await arch.connect();
    await arch.disconnect();
    push("disconnect");
    expect(seen).toHaveLength(1);

    await arch.connect();
    push("disconnect");
    await arch.disconnect();
    expect(seen).toHaveLength(2);
  });

  it("disconnect a page that only resumed an earlier connection", async () => {
    const { arch } = await loadProviders();
    const seen = record(arch, ["disconnect"]);
    push("disconnect");
    expect(seen).toHaveLength(1);
  });

  it("connect() resolves with the network", async () => {
    const { arch, bitcoin } = await loadProviders();
    expect(await arch.connect()).toMatchObject({ address: ACCOUNT.address, network: "testnet4" });
    expect(await bitcoin.connect()).toMatchObject({ address: ACCOUNT.address, network: "testnet4" });
  });

  it("keep wallet-standard accounts current", async () => {
    const { standard } = await loadProviders();
    const changes: string[][] = [];
    standard.features["standard:events"].on("change", ({ accounts }: any) =>
      changes.push(accounts.map((a: { address: string }) => a.address)),
    );

    await standard.features["standard:connect"].connect();
    push("accountChanged", { ...ACCOUNT, address: "bc1pexample" });
    expect(standard.accounts[0].chains).toContain("bitcoin:mainnet");
    push("accountChanged", null);
    push("disconnect");

    expect(changes).toEqual([[ACCOUNT.address], ["bc1pexample"], []]);
    expect(standard.accounts).toEqual([]);
  });
});
