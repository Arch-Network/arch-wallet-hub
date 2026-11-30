import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The background service worker must refuse a SIGN_MESSAGE whose bytes look
 * like an Arch transaction hash before an approval window opens: signing it
 * would hand the dapp a valid transaction signature behind a "Sign message"
 * prompt. Ordinary messages and SIGN_ARCH_MESSAGE_HASH must still reach the
 * popup.
 */

const pendingSet = vi.hoisted(() => vi.fn(async (_req: unknown) => undefined));
const windowsCreate = vi.hoisted(() => vi.fn(async (_opts: unknown) => ({ id: 42 })));

vi.mock("../../state/wallet-store", () => ({
  walletStore: {
    initialize: vi.fn(),
    getState: vi.fn(async () => ({ openAs: "popup", network: "testnet" })),
    isSiteConnected: vi.fn(async () => true),
    getSitePermissions: vi.fn(async () => null),
    lock: vi.fn(async () => undefined),
  },
}));
vi.mock("../pending-requests", () => ({
  pendingRequestsStore: {
    clearAll: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    set: pendingSet,
    remove: vi.fn(async () => undefined),
  },
}));
vi.mock("../../crypto/keystore", () => ({ keystore: { isUnlocked: vi.fn(), isSealed: vi.fn() } }));
vi.mock("../../state/open-as-preference", () => ({
  OPEN_AS_KEY: "open_as",
  readOpenAsPreference: vi.fn(async () => "popup"),
}));
vi.mock("../../utils/log", () => ({
  applyDiagnosticsRuntime: vi.fn(),
  GET_RECENT_LOGS_MESSAGE: "GET_RECENT_LOGS",
  getRecentLogs: vi.fn(() => []),
  installGlobalErrorHandlers: vi.fn(),
}));
vi.mock("../../utils/notifications", () => ({ installNotificationClickHandler: vi.fn() }));
vi.mock("../../utils/popup-bounds", () => ({
  readPopupBounds: vi.fn(async () => ({ width: 400, height: 600 })),
}));
vi.mock("../../utils/wallet-window", () => ({
  forgetWalletWindowId: vi.fn(async () => undefined),
  openOrFocusWalletWindow: vi.fn(async () => undefined),
}));
vi.mock("../../utils/wallet-autoclose", () => ({
  CLOSE_THIS_WINDOW_MESSAGE: "CLOSE_THIS_WINDOW",
  SHOULD_CLOSE_WALLET_WINDOW_MESSAGE: "SHOULD_CLOSE_WALLET_WINDOW",
  suppressWalletAutoClose: vi.fn(async () => undefined),
  walletDismissAllowed: vi.fn(() => false),
}));
vi.mock("../../wallets/relink", () => ({ relinkedAddresses: vi.fn() }));

const EXTENSION_ID = "arch-wallet-test";
type Listener = (...args: any[]) => unknown;
const listeners = new Map<string, Listener>();

/** Chrome API stub: every member exists, calls resolve to undefined, listeners are recorded by path. */
function chromeStub(path: string, overrides: Record<string, unknown> = {}): any {
  return new Proxy(() => Promise.resolve(undefined), {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop in overrides) return overrides[prop];
      if (prop === "then") return undefined;
      if (prop === "addListener") return (cb: Listener) => listeners.set(path, cb);
      return chromeStub(`${path}.${prop}`);
    },
  });
}

type Response = { id: string; success: boolean; error?: string; requestId?: string };

function send(message: Record<string, unknown>): Promise<Response> {
  const onMessage = listeners.get("chrome.runtime.onMessage");
  if (!onMessage) throw new Error("background did not register runtime.onMessage");
  return new Promise((resolve) => {
    onMessage(message, { id: EXTENSION_ID, tab: { id: 7, url: "https://dapp.example/app" } }, resolve);
  });
}

const asciiHex = (s: string) =>
  Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("");
// Shape of SanitizedMessageUtil.hash: lowercase hex of a 32-byte digest.
const TX_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

beforeAll(async () => {
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal(
    "chrome",
    chromeStub("chrome", {
      runtime: chromeStub("chrome.runtime", {
        id: EXTENSION_ID,
        getURL: (p: string) => `chrome-extension://${EXTENSION_ID}${p}`,
      }),
      windows: chromeStub("chrome.windows", { create: windowsCreate }),
    }),
  );
  const main = (await import("../../../entrypoints/background")).default as unknown as () => void;
  main();
});

beforeEach(() => {
  windowsCreate.mockClear();
  pendingSet.mockClear();
});

describe("background SIGN_MESSAGE intake", () => {
  it.each([
    ["64 lowercase hex chars", asciiHex(TX_HASH)],
    ["64 uppercase hex chars", asciiHex(TX_HASH.toUpperCase())],
    ["0x-prefixed hex chars", asciiHex(`0x${TX_HASH}`)],
    ["32 raw bytes", TX_HASH],
  ])("refuses a transaction-hash-like message (%s) without opening a popup", async (_label, message) => {
    const res = await send({ id: "r1", type: "SIGN_MESSAGE", payload: { message } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/transaction hash/);
    expect(windowsCreate).not.toHaveBeenCalled();
    expect(pendingSet).not.toHaveBeenCalled();
  });

  it("refuses a SIGN_MESSAGE with no message", async () => {
    const res = await send({ id: "r2", type: "SIGN_MESSAGE", payload: {} });
    expect(res.success).toBe(false);
    expect(windowsCreate).not.toHaveBeenCalled();
  });

  it("opens the approval popup for an ordinary message", async () => {
    const res = await send({ id: "r3", type: "SIGN_MESSAGE", payload: { message: asciiHex("Hello, Arch!") } });
    expect(res.error).toBe("__PENDING__");
    expect(windowsCreate).toHaveBeenCalledTimes(1);
    expect(pendingSet).toHaveBeenCalledTimes(1);
  });

  it("still opens the approval popup for SIGN_ARCH_MESSAGE_HASH", async () => {
    const res = await send({ id: "r4", type: "SIGN_ARCH_MESSAGE_HASH", payload: { messageHashHex: TX_HASH } });
    expect(res.error).toBe("__PENDING__");
    expect(windowsCreate).toHaveBeenCalledTimes(1);
  });
});
