import { describe, it, expect } from "vitest";
import { runeViewFromResults } from "../rune-view";
import { HubIndexerError } from "../../../utils/hub-error";
import type { BtcAddressRunesResponse, BtcRuneMetadata } from "../../../utils/indexer";

const RUNE = "840000:3";
const balances: BtcAddressRunesResponse = {
  address: "bc1p",
  balances: [{ rune_id: RUNE, spaced_name: "DOG•GO", amount: "12345", divisibility: 2, symbol: "D" }],
};
const meta: BtcRuneMetadata = { rune_id: RUNE, spaced_name: "DOG•GO", divisibility: 2 };

const ok = <T,>(value: T): PromiseSettledResult<T> => ({ status: "fulfilled", value });
const fail = (reason: unknown): PromiseRejectedResult => ({ status: "rejected", reason });
const notFound = new HubIndexerError("nope", { status: 502, upstreamStatus: 404 });
const down = new TypeError("Failed to fetch");

describe("runeViewFromResults", () => {
  it("uses the held balance", () => {
    const r = runeViewFromResults(RUNE, ok(balances), ok(meta));
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.view.balance?.amount).toBe("12345");
    expect(r.view.balanceUnavailable).toBe(false);
  });

  it("shows a zero balance only when the balance read succeeded", () => {
    const r = runeViewFromResults(RUNE, ok({ address: "bc1p", balances: [] }), ok(meta));
    expect(r.kind === "ok" && r.view.balance === null && !r.view.balanceUnavailable).toBe(true);
  });

  it("marks the balance unknown, not zero, when its read failed", () => {
    const r = runeViewFromResults(RUNE, fail(down), ok(meta));
    expect(r.kind === "ok" && r.view.balanceUnavailable).toBe(true);
  });

  it("treats a 404 on the address as holding none", () => {
    const r = runeViewFromResults(RUNE, fail(notFound), ok(meta));
    expect(r.kind === "ok" && !r.view.balanceUnavailable).toBe(true);
  });

  it("is an error, not 'not found', when both reads failed", () => {
    const both = runeViewFromResults(RUNE, fail(down), fail(down));
    expect(both).toEqual({ kind: "error", error: down });
    const metaOnly = runeViewFromResults(RUNE, ok({ address: "bc1p", balances: [] }), fail(down));
    expect(metaOnly).toEqual({ kind: "error", error: down });

    const limited = new HubIndexerError("slow down", { status: 429 });
    const withLimit = runeViewFromResults(RUNE, fail(limited), fail(down));
    expect(withLimit).toEqual({ kind: "error", error: limited });
  });

  it("is not found when both reads succeeded without the rune", () => {
    expect(runeViewFromResults(RUNE, ok({ address: "bc1p", balances: [] }), ok(null)).kind).toBe("not-found");
    expect(runeViewFromResults(RUNE, fail(notFound), fail(notFound)).kind).toBe("not-found");
  });

  it("falls back to metadata when the account has no ordinals address", () => {
    const r = runeViewFromResults(RUNE, undefined, ok(meta));
    expect(r.kind === "ok" && r.view.balance === null && r.view.spacedName === "DOG•GO").toBe(true);
  });
});
