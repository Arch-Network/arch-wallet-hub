import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_REQUEST_TTL_MS, SUBMIT_GRACE_MS } from "../../messaging/request-timing";
import { RpcChannel } from "../rpc-channel";

const MINUTE = 60_000;
const ORIGIN = "https://dapp.example";

describe("how long a page waits for the wallet", () => {
  let listeners: Set<(event: any) => void>;
  let sent: any[];

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Set();
    sent = [];
    vi.stubGlobal("window", {
      location: { origin: ORIGIN },
      postMessage: (data: unknown) => sent.push(data),
      addEventListener: (_type: string, cb: any) => listeners.add(cb),
      removeEventListener: (_type: string, cb: any) => listeners.delete(cb),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const start = (type: string, timeoutMs?: number) => {
    const outcome = vi.fn();
    new RpcChannel().request(type, {}, timeoutMs).then(outcome, (e: Error) => outcome(e.message));
    return outcome;
  };
  const answer = (data: unknown) => {
    const { id } = sent[0].payload;
    const response = { success: true, data };
    const event = {
      source: window,
      origin: ORIGIN,
      data: { channel: "arch-wallet-provider", direction: "to-page", id, response },
    };
    for (const listener of [...listeners]) listener(event);
  };

  it("a transfer is still waiting while the user can approve it, and gets the late answer", async () => {
    const outcome = start("SEND_TRANSFER");
    await vi.advanceTimersByTimeAsync(2 * MINUTE + 1);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PENDING_REQUEST_TTL_MS + SUBMIT_GRACE_MS - 2 * MINUTE);
    expect(outcome).not.toHaveBeenCalled();
    answer({ txid: "ab" });
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledExactlyOnceWith({ txid: "ab" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up in the end when no answer comes", async () => {
    const outcome = start("SEND_TRANSFER");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(outcome).toHaveBeenCalledExactlyOnceWith("Request timed out");
    expect(listeners.size).toBe(0);
  });

  it("other requests keep the two minutes, and an explicit timeout wins", async () => {
    const balance = start("GET_BALANCE");
    const short = start("SEND_TRANSFER", 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(short).toHaveBeenCalledWith("Request timed out");
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1_001);
    expect(balance).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(balance).toHaveBeenCalledWith("Request timed out");
  });

  it("rejects with a TimeoutError a dapp can check", async () => {
    const rejected = new RpcChannel().request("GET_BALANCE", {}, 1_000).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await rejected).toMatchObject({ name: "TimeoutError", code: "TIMEOUT" });
  });

  it.each([
    [{ error: "Request expired", code: "TIMEOUT" }, { name: "TimeoutError", code: "TIMEOUT", message: "Request expired" }],
    [{ error: "Nope", code: "UNSUPPORTED" }, { name: "Error", code: "UNSUPPORTED", message: "Nope" }],
  ])("keeps the wallet's code from %o", async (failure, expected) => {
    const rejected = new RpcChannel().request("GET_BALANCE").catch((e: unknown) => e);
    const { id } = sent[0].payload;
    const data = { channel: "arch-wallet-provider", direction: "to-page", id, response: { success: false, ...failure } };
    for (const listener of [...listeners]) listener({ source: window, origin: ORIGIN, data });
    expect(await rejected).toMatchObject(expected);
  });
});
