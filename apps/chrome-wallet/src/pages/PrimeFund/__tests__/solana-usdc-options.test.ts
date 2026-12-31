// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { funding } from "../../../prime/funding-client";
import type { AusdBridgeStatus, AusdRoute } from "../../../prime/funding-types";
import SolanaUsdcOptions from "../SolanaUsdcOptions";

vi.mock("../../../prime/funding-client", () => ({ funding: { ausdStatus: vi.fn() } }));

const route: AusdRoute = {
  routeId: 19,
  sourceNetwork: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  minimumDeposit: "12500000",
  minimumWithdrawal: "0",
  withdrawalFee: "0",
  decimals: 6,
  destinations: ["wallet"],
};

const active: AusdBridgeStatus = { routes: [route], depositsPaused: false, withdrawalsPaused: false };
const read = vi.mocked(funding.ausdStatus);
let host: HTMLDivElement;
let root: Root;

function render(overrides: Partial<AusdRoute> = {}, enabled = true) {
  act(() => root.render(createElement(SolanaUsdcOptions, { route: { ...route, ...overrides }, enabled })));
}

async function toggle(open: boolean) {
  const panel = host.querySelector("details")!;
  await act(async () => {
    panel.open = open;
    panel.dispatchEvent(new Event("toggle"));
  });
}

describe("Solana funding before the aUSD deposit", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    read.mockReset().mockResolvedValue(active);
    host = document.createElement("div");
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not fetch or link until an eligible route is expanded", () => {
    render({}, false);
    expect(host.innerHTML).toBe("");
    for (const change of [{ routeId: 1 }, { sourceNetwork: "eip155:1" }, { decimals: 18 }, { minimumDeposit: "" }]) {
      render(change);
      expect(host.innerHTML).toBe("");
    }
    render();
    expect(host.querySelector("a")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("starts collapsed again after switching back to Solana", async () => {
    render();
    await toggle(true);
    render({ routeId: 1 });
    render();
    expect(host.querySelector("details")!.open).toBe(false);
    expect(host.querySelector("a")).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps funding separate and opens only fixed destinations after a fresh check", async () => {
    render();
    await toggle(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("12.5 USDC separately");
    expect(host.textContent).toContain("your own Solana wallet");
    expect(host.textContent).toContain("may earn a fee");
    const links = Array.from(host.querySelectorAll("a"));
    expect(links.map((link) => link.href)).toEqual([
      "https://www.bitpont.com/swap/sol/usdc/#swap-workspace",
      "https://www.bitpont.com/bridge/polygon/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/arbitrum/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/evm-56/usdc/solana/usdc/#bridgeTicket",
    ]);
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
    }
  });

  it.each([
    { depositsPaused: true },
    { routes: [] },
    { routes: [{ ...route, sourceNetwork: "eip155:1" }] },
    { routes: [{ ...route, decimals: 9 }] },
    { routes: [{ ...route, destinations: [] }] },
    { routes: [{ ...route, minimumDeposit: "20000000" }] },
  ])("withholds links when the bridge status changes to %j", async (change) => {
    read.mockResolvedValueOnce({ ...active, ...change });
    render();
    await toggle(true);
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).not.toContain("12.5 USDC");
  });

  it("withholds links on failure and checks again on reopening", async () => {
    read.mockRejectedValueOnce(new Error("offline"));
    render();
    await toggle(true);
    expect(host.querySelector("a")).toBeNull();
    await toggle(false);
    await toggle(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll("a")).toHaveLength(4);
  });

  it("discards the old minimum while away and waits for a new check on return", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    render();
    await toggle(true);
    expect(host.querySelectorAll("a")).toHaveLength(4);
    expect(host.textContent).toContain("12.5 USDC");

    visibility.mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(host.querySelector("details")!.open).toBe(false);
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).not.toContain("12.5 USDC");

    visibility.mockReturnValue("visible");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValueOnce({ ...active, depositsPaused: true });
    await toggle(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toContain("Deposits are paused");
  });

  it("ignores a late success after reopening on a paused route", async () => {
    let finish!: (value: AusdBridgeStatus) => void;
    read.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render();
    await toggle(true);
    expect(host.querySelector("a")).toBeNull();
    await toggle(false);
    read.mockResolvedValueOnce({ ...active, depositsPaused: true });
    await toggle(true);
    await act(async () => finish(active));
    expect(host.querySelector("a")).toBeNull();
  });
});
