import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AusdRoute } from "../../../prime/funding-types";
import SolanaUsdcOptions from "../SolanaUsdcOptions";

const route: AusdRoute = {
  routeId: 19,
  sourceNetwork: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  minimumDeposit: "12500000",
  minimumWithdrawal: "0",
  withdrawalFee: "0",
  decimals: 6,
  destinations: ["wallet"],
};

function render(overrides: Partial<AusdRoute>, enabled = true) {
  return renderToStaticMarkup(createElement(SolanaUsdcOptions, { route: { ...route, ...overrides }, enabled }));
}

describe("Solana funding before the aUSD deposit", () => {
  it("requires opt-in and a recognized Solana mainnet route with a valid minimum", () => {
    expect(render({}, false)).toBe("");
    for (const change of [{ routeId: 1 }, { sourceNetwork: "eip155:1" }, { decimals: 18 }, { minimumDeposit: "" }]) {
      expect(render(change)).toBe("");
    }
  });

  it("keeps funding separate, shows the current minimum and opens only fixed destinations", () => {
    const html = render({});
    expect(html).toContain("12.5 USDC separately");
    expect(html).toContain("your own Solana wallet");
    expect(html).toContain("may earn a fee");
    expect([...html.matchAll(/href="([^"]+)"/g)].map(([, url]) => url)).toEqual([
      "https://www.bitpont.com/swap/sol/usdc/#swap-workspace",
      "https://www.bitpont.com/bridge/polygon/usdc/solana/usdc/#bridgeTicket",
    ]);
    expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(2);
  });
});
