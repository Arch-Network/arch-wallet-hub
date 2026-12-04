import { afterEach, describe, expect, it, vi } from "vitest";

const getState = vi.fn();
vi.mock("../../state/wallet-store", () => ({
  walletStore: { getState: () => getState() },
}));
vi.mock("../indexer", () => ({ invalidateIndexerCache: vi.fn() }));
vi.mock("../hub-session-store", () => ({ readHubToken: vi.fn() }));

import { createStandaloneHubClient } from "../sdk";
import { DEFAULT_STATE } from "../../state/types";

async function sentNetwork(): Promise<string | null> {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ apiBaseUrl: "https://api.turnkey.com", organizationId: "org" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const { client } = await createStandaloneHubClient("missing key");
  await client.getTurnkeyConfig();
  const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
  return new Headers(init.headers).get("x-network");
}

describe("createStandaloneHubClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    getState.mockReset();
  });

  it("sends the wallet's network instead of the SDK's testnet default", async () => {
    getState.mockResolvedValue({ ...DEFAULT_STATE, network: "mainnet", hubApiKey: "k" });
    expect(await sentNetwork()).toBe("mainnet");
  });

  it("maps testnet4 to the Hub's testnet", async () => {
    getState.mockResolvedValue({ ...DEFAULT_STATE, network: "testnet4", hubApiKey: "k" });
    expect(await sentNetwork()).toBe("testnet");
  });

  it("refuses to build without an API key", async () => {
    getState.mockResolvedValue({ ...DEFAULT_STATE, hubApiKey: "" });
    await expect(createStandaloneHubClient("missing key")).rejects.toThrow("missing key");
  });

  it("refuses a plaintext HTTP Hub URL on mainnet", async () => {
    getState.mockResolvedValue({
      ...DEFAULT_STATE,
      network: "mainnet",
      hubBaseUrl: "http://hub.arch.network",
      hubApiKey: "k",
    });
    await expect(createStandaloneHubClient("missing key")).rejects.toThrow(/non-HTTPS Hub on mainnet/);
  });
});
