import { describe, expect, it, vi } from "vitest";
import { WalletHubError } from "@arch-network/wallet-hub-sdk";

import {
  isAmbiguousSubmitError,
  outcomeFromHubStatus,
  pollSigningRequestOutcome,
  submitSigningRequestSafely,
} from "../hub-submit-outcome";
import { HubRateLimitError } from "../hub-rate-limit";

/**
 * A Hub transfer whose broadcast reply was lost must come back `pending`
 * (with its txid when the Hub has one), never as a thrown failure: the
 * Send / Approve screens turn a thrown error into "Confirm" again, which
 * signs a new request and sends twice.
 */

const ID = "sr-1";
const BODY = { externalUserId: "u", signature64Hex: "ab".repeat(64) };
const TX = { txid: "base58tx", txidHex: "aa".repeat(32), txidBase58: "base58tx" };

const row = (status: string, result: unknown = null, error: unknown = null) =>
  ({ signingRequestId: ID, status, result, error }) as any;

function client(opts: { submit: () => Promise<any>; get?: () => Promise<any> }) {
  return {
    submitSigningRequest: vi.fn(opts.submit),
    getSigningRequest: vi.fn(opts.get ?? (async () => row("pending"))),
  };
}

const noDelays = { recheckDelaysMs: [0, 0] };

describe("outcomeFromHubStatus", () => {
  it("maps submitted to pending with the txid", () => {
    expect(outcomeFromHubStatus(ID, "submitted", { ...TX, broadcastStatus: "unknown" })).toMatchObject({
      kind: "pending",
      txid: "base58tx",
    });
  });

  it("maps an on-chain failure to failed with its reason", () => {
    expect(
      outcomeFromHubStatus(ID, "failed", null, { ...TX, status: { type: "failed", message: "custom program error" } }),
    ).toMatchObject({ kind: "failed", txid: "base58tx", message: "Transaction failed on chain: custom program error" });
  });

  it("leaves pending (never submitted) to the caller", () => {
    expect(outcomeFromHubStatus(ID, "pending", null)).toBeNull();
  });
});

describe("isAmbiguousSubmitError", () => {
  it.each([
    [new Error("WalletHub network error: Failed to fetch"), true],
    [new Error("WalletHub request timed out after 30000ms: /x"), true],
    [new WalletHubError("WalletHub error 500", 500, undefined), true],
    [new WalletHubError("WalletHub error 502", 502, undefined), true],
    [new WalletHubError("WalletHub error 409", 409, undefined), true],
    [new WalletHubError("WalletHub error 422", 422, undefined), false],
    [new WalletHubError("WalletHub error 400", 400, undefined), false],
    [new HubRateLimitError(5_000), false],
  ])("%s → %s", (err, expected) => {
    expect(isAmbiguousSubmitError(err)).toBe(expected);
  });
});

describe("submitSigningRequestSafely", () => {
  it("returns pending with the txid when the Hub could not confirm the broadcast", async () => {
    const c = client({ submit: async () => ({ signingRequestId: ID, status: "submitted", result: { ...TX, broadcastStatus: "unknown" } }) });
    await expect(submitSigningRequestSafely(c, ID, BODY)).resolves.toMatchObject({ kind: "pending", txid: "base58tx" });
    expect(c.getSigningRequest).not.toHaveBeenCalled();
  });

  it("returns failed (not success) when the Hub reports an on-chain failure", async () => {
    const c = client({
      submit: async () => ({ signingRequestId: ID, status: "failed", result: { ...TX, status: { type: "failed", message: "boom" } } }),
    });
    await expect(submitSigningRequestSafely(c, ID, BODY)).resolves.toMatchObject({ kind: "failed", txid: "base58tx" });
  });

  it("asks the Hub after a 5xx and reports the submitted request as pending", async () => {
    const c = client({
      submit: async () => {
        throw new WalletHubError("WalletHub error 500", 500, undefined);
      },
      get: async () => row("submitted", TX),
    });
    await expect(submitSigningRequestSafely(c, ID, BODY, noDelays)).resolves.toMatchObject({ kind: "pending", txid: "base58tx" });
  });

  it("reports a request the Hub already settled after a dropped connection", async () => {
    const c = client({
      submit: async () => {
        throw new Error("WalletHub network error: Failed to fetch");
      },
      get: async () => row("succeeded", TX),
    });
    await expect(submitSigningRequestSafely(c, ID, BODY, noDelays)).resolves.toMatchObject({ kind: "succeeded", txid: "base58tx" });
  });

  it("rethrows the original error when the Hub never took the signature", async () => {
    const original = new Error("WalletHub network error: Failed to fetch");
    const c = client({
      submit: async () => {
        throw original;
      },
      get: async () => row("pending"),
    });
    await expect(submitSigningRequestSafely(c, ID, BODY, noDelays)).rejects.toBe(original);
    expect(c.getSigningRequest).toHaveBeenCalledTimes(2);
  });

  it("returns pending without a txid when the Hub can't be reached at all", async () => {
    const c = client({
      submit: async () => {
        throw new Error("WalletHub request timed out after 30000ms: /submit");
      },
      get: async () => {
        throw new Error("WalletHub network error: offline");
      },
    });
    await expect(submitSigningRequestSafely(c, ID, BODY, noDelays)).resolves.toEqual({
      kind: "pending",
      signingRequestId: ID,
      txid: null,
      result: null,
    });
  });

  it("rethrows a definitive refusal without asking the Hub", async () => {
    const refused = new WalletHubError("WalletHub error 422: rejected", 422, undefined);
    const c = client({
      submit: async () => {
        throw refused;
      },
    });
    await expect(submitSigningRequestSafely(c, ID, BODY)).rejects.toBe(refused);
    expect(c.getSigningRequest).not.toHaveBeenCalled();
  });
});

describe("pollSigningRequestOutcome", () => {
  const start = { kind: "pending" as const, signingRequestId: ID, txid: "base58tx", result: TX };

  it("polls until the Hub reports a final status", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(row("submitted", TX))
      .mockRejectedValueOnce(new Error("WalletHub network error"))
      .mockResolvedValueOnce(row("succeeded", { ...TX, processedTransaction: {} }));
    const out = await pollSigningRequestOutcome({ getSigningRequest: get }, start, { intervalMs: 0, timeoutMs: 1_000 });
    expect(out).toMatchObject({ kind: "succeeded", txid: "base58tx" });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("returns still-pending when time runs out", async () => {
    const get = vi.fn(async () => row("submitted", TX));
    const out = await pollSigningRequestOutcome({ getSigningRequest: get }, start, { intervalMs: 5, timeoutMs: 20 });
    expect(out.kind).toBe("pending");
  });

  it("returns a start that is already final without polling", async () => {
    const get = vi.fn();
    const done = { kind: "succeeded" as const, signingRequestId: ID, txid: "t", result: null };
    await expect(pollSigningRequestOutcome({ getSigningRequest: get }, done)).resolves.toBe(done);
    expect(get).not.toHaveBeenCalled();
  });
});
