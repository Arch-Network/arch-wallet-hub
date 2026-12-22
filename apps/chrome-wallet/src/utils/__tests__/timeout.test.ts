import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletHubError, WalletHubTimeoutError } from "@arch-network/wallet-hub-sdk";
import { readProviderBalance } from "../../messaging/get-balance";
import { HubIndexerError } from "../hub-error";
import { ArchHubIndexerClient } from "../hub-indexer";
import { hubIndexerRouteBackoff } from "../hub-indexer-backoff";
import { isAmbiguousSubmitError } from "../hub-submit-outcome";
import { loadFailureMessage } from "../load-failure";
import { formatWalletHubError } from "../sdk";
import { isTimeoutError, TimeoutError, withTimeout } from "../timeout";

const sdkTimeout = () => new WalletHubTimeoutError("WalletHub request timed out after 30000ms: /x", 30_000);
const SLOW_HUB = "Wallet Hub didn't respond in time. If you were sending, check your activity before trying again.";

afterEach(() => hubIndexerRouteBackoff.clear());

describe("withTimeout", () => {
  it("rejects with a TimeoutError once the time is up", async () => {
    const err = await withTimeout(new Promise(() => {}), 5, "too slow").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TimeoutError);
    expect(err).toMatchObject({ name: "TimeoutError", code: "TIMEOUT", message: "too slow" });
  });

  it("passes a result or a failure through and leaves no timer behind", async () => {
    vi.useFakeTimers();
    try {
      await expect(withTimeout(Promise.resolve(7), 1_000, "x")).resolves.toBe(7);
      const failure = new TypeError("offline");
      await expect(withTimeout(Promise.reject(failure), 1_000, "x")).rejects.toBe(failure);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isTimeoutError", () => {
  it.each([
    ["the wallet's own", new TimeoutError("x")],
    ["the Hub SDK's", sdkTimeout()],
    ["a Hub answer marked TIMEOUT", new WalletHubError("x", 502, undefined, "TIMEOUT")],
    ["AbortSignal.timeout's", new DOMException("x", "TimeoutError")],
  ])("is true for %s", (_what, err) => {
    expect(isTimeoutError(err)).toBe(true);
  });

  it.each([new Error("Request timed out"), new TypeError("Failed to fetch"), null, "TIMEOUT"])(
    "goes by type, not wording: false for %s",
    (err) => {
      expect(isTimeoutError(err)).toBe(false);
    },
  );
});

describe("what the user is told", () => {
  it("says a read timed out, not that the connection is broken", () => {
    expect(loadFailureMessage(sdkTimeout(), "your tokens")).toBe("Loading your tokens timed out. Try again.");
    expect(loadFailureMessage(new TypeError("Failed to fetch"), "your tokens")).toMatch(/^Couldn't load your tokens/);
  });

  it("warns that a Hub call that timed out may have gone through", () => {
    expect(formatWalletHubError(sdkTimeout())).toBe(SLOW_HUB);
    const answered = new WalletHubError('WalletHub error 502 Bad Gateway: {"message":"x"}', 502, undefined, "TIMEOUT");
    expect(formatWalletHubError(answered)).toBe(SLOW_HUB);
  });

  it("does not blame the Hub for another timeout", () => {
    expect(formatWalletHubError(new TimeoutError("Timed out waiting for a passkey"))).toBe(
      "Timed out waiting for a passkey",
    );
  });
});

describe("a send that timed out", () => {
  it("is still treated as possibly broadcast", () => {
    expect(isAmbiguousSubmitError(sdkTimeout())).toBe(true);
    expect(isAmbiguousSubmitError(new WalletHubError("x", 504, undefined, "TIMEOUT"))).toBe(true);
  });
});

describe("Hub indexer reads", () => {
  const clientAnswering = (status: number, body: string) =>
    new ArchHubIndexerClient({
      hubBaseUrl: "https://hub.test",
      hubApiKey: "key",
      installId: "install",
      network: "testnet",
      fetchImpl: (async () => new Response(body, { status })) as unknown as typeof fetch,
    });
  const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

  it.each([
    ["the Hub's TIMEOUT code", 502, JSON.stringify({ message: "Indexer request timeout", code: "TIMEOUT" })],
    ["a gateway's bare 504", 504, "<html>Gateway Time-out</html>"],
  ])("keeps %s on the error", async (_what, status, body) => {
    const err = await failure(clientAnswering(status, body).getNetworkStats());
    expect(err).toBeInstanceOf(HubIndexerError);
    expect(err).toMatchObject({ status, code: "TIMEOUT" });
    expect(isTimeoutError(err)).toBe(true);
  });

  it("keeps it on the error replayed during a backoff window", async () => {
    const client = clientAnswering(502, JSON.stringify({ message: "slow", code: "TIMEOUT" }));
    await failure(client.getAccountSummary("a1"));
    hubIndexerRouteBackoff.recordFailure("k", { status: 502, retryAfterMs: null, message: "slow", code: "TIMEOUT" });
    expect(() => hubIndexerRouteBackoff.assertAllowed("k")).toThrow(expect.objectContaining({ code: "TIMEOUT" }));
  });

  it("marks no other failure", async () => {
    const err = await failure(clientAnswering(502, JSON.stringify({ message: "down" })).getNetworkStats());
    expect(isTimeoutError(err)).toBe(false);
  });
});

describe("a dapp's balance read", () => {
  const account = { archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7" } as never;
  const read = (error: unknown) =>
    readProviderBalance(account, async () => ({
      getAccountSummary: async () => {
        throw error;
      },
    })).catch((e: unknown) => e);

  it("stays a timeout behind the friendlier wording", async () => {
    const err = await read(sdkTimeout());
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as Error).message).toBe("Loading the balance timed out. Try again.");
  });

  it("stays a plain error otherwise", async () => {
    expect(isTimeoutError(await read(new Error("boom")))).toBe(false);
  });
});
