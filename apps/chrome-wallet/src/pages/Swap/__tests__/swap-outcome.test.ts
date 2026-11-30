import { describe, expect, it, vi } from "vitest";
import { TransactionPendingError } from "@arch/swap-engine";

import {
  BACKGROUND_CONFIRM,
  classifySwapError,
  followPendingSwap,
  pendingSwapCopy,
} from "../swap-outcome";

describe("classifySwapError", () => {
  it("keeps a swap with a txid pending and confirming, not failed", () => {
    expect(classifySwapError(new TransactionPendingError("tx1", "not-confirmed", "slow"))).toEqual({
      kind: "pending",
      pending: { txid: "tx1", phase: "confirming" },
    });
  });

  it("keeps a swap whose submit reply was lost pending, with no txid to follow", () => {
    expect(classifySwapError(new TransactionPendingError(null, "submit-unanswered", "lost"))).toEqual({
      kind: "pending",
      pending: { txid: null, phase: "unconfirmed" },
    });
  });

  it("reports anything else as a failure", () => {
    expect(classifySwapError(new Error("PropAMM swap failed: HTTP 400"))).toEqual({
      kind: "failed",
      message: "PropAMM swap failed: HTTP 400",
    });
    expect(classifySwapError("nope")).toEqual({ kind: "failed", message: "Swap failed" });
  });
});

describe("followPendingSwap", () => {
  it("polls with the background budget and reports confirmation", async () => {
    const wait = vi.fn(async () => {});
    await expect(followPendingSwap("tx1", { wait })).resolves.toEqual({ kind: "confirmed" });
    expect(wait).toHaveBeenCalledWith("tx1", expect.objectContaining(BACKGROUND_CONFIRM));
  });

  it("reports a chain failure as failed", async () => {
    const wait = vi.fn(async () => {
      throw new Error("slippage exceeded");
    });
    await expect(followPendingSwap("tx1", { wait })).resolves.toEqual({
      kind: "failed",
      message: "slippage exceeded",
    });
  });

  it("reports running out of time as unconfirmed, not failed", async () => {
    const wait = vi.fn(async () => {
      throw new TransactionPendingError("tx1", "not-confirmed", "slow");
    });
    await expect(followPendingSwap("tx1", { wait })).resolves.toEqual({ kind: "unconfirmed" });
  });

  it("rejects when aborted so an unmounted page doesn't update", async () => {
    const controller = new AbortController();
    const wait = vi.fn(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    await expect(followPendingSwap("tx1", { wait, signal: controller.signal })).rejects.toThrow("aborted");
  });
});

describe("pendingSwapCopy", () => {
  it("never words a pending swap as failed", () => {
    for (const p of [
      { txid: "tx1", phase: "confirming" as const },
      { txid: "tx1", phase: "unconfirmed" as const },
      { txid: null, phase: "unconfirmed" as const },
    ]) {
      const { title, detail } = pendingSwapCopy(p);
      expect(`${title} ${detail}`.toLowerCase()).not.toContain("fail");
    }
  });
});
