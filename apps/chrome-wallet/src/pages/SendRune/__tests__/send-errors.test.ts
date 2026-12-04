import { describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
}));

import { HubIndexerError } from "../../../utils/hub-error";
import { describeBroadcastError } from "../send-errors";

describe("describeBroadcastError", () => {
  it("treats rate-limit errors as busy", () => {
    const err = new HubIndexerError("Rate limit exceeded", { status: 429 });
    expect(describeBroadcastError(err)).toContain("network is busy");
  });

  it("reports definitive rejection for upstream HTTP 400 from the Hub", () => {
    const err = new HubIndexerError("Indexer error", { status: 502, upstreamStatus: 400 });
    expect(describeBroadcastError(err)).toContain("didn't accept this transaction, so nothing was sent");
  });

  it("reports definitive rejection for direct indexer 400 mempool rejection", () => {
    const err = new Error('Indexer POST /btc/tx 400 Bad Request: {"code":-26}');
    expect(describeBroadcastError(err)).toContain("didn't accept this transaction, so nothing was sent");
  });

  it("does NOT claim nothing was sent on upstream 5xx errors", () => {
    const err = new HubIndexerError("Indexer unavailable", { status: 502, upstreamStatus: 503 });
    const msg = describeBroadcastError(err);
    expect(msg).not.toContain("nothing was sent");
    expect(msg).toContain("Couldn't confirm whether this transaction was broadcast");
  });

  it("does NOT claim nothing was sent on network errors or timeouts", () => {
    for (const err of [
      new TypeError("Failed to fetch"),
      Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
      new Error("Indexer POST /btc/tx 504 Gateway Timeout"),
    ]) {
      const msg = describeBroadcastError(err);
      expect(msg).not.toContain("nothing was sent");
      expect(msg).toContain("Couldn't confirm whether this transaction was broadcast");
    }
  });

  it("does NOT claim nothing was sent if bitcoind says the tx is already known", () => {
    const err = new HubIndexerError("Transaction already in block chain", {
      status: 502,
      upstreamStatus: 400,
    });
    const msg = describeBroadcastError(err);
    expect(msg).not.toContain("nothing was sent");
    expect(msg).toContain("Couldn't confirm whether this transaction was broadcast");
  });
});
