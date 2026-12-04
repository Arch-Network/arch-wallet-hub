import { describe, expect, it } from "vitest";
import { createFetchSequence } from "../fetch-sequence";

describe("createFetchSequence", () => {
  it("only the newest load is current", () => {
    const seq = createFetchSequence();
    const first = seq.begin("mainnet:a");
    expect(first.isCurrent()).toBe(true);
    const second = seq.begin("mainnet:a");
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });

  it("flags a key change, but not the first load or a same-key refresh", () => {
    const seq = createFetchSequence();
    expect(seq.begin("mainnet:a").keyChanged).toBe(false);
    expect(seq.begin("mainnet:a").keyChanged).toBe(false);
    expect(seq.begin("testnet4:a").keyChanged).toBe(true);
    expect(seq.begin("testnet4:b").keyChanged).toBe(true);
  });

  it("an account switch mid-load supersedes the old account's load", () => {
    const seq = createFetchSequence();
    const a = seq.begin("mainnet:a");
    seq.begin("mainnet:b");
    expect(a.isCurrent()).toBe(false);
  });

  it("reset supersedes everything and forgets the shown key", () => {
    const seq = createFetchSequence();
    const a = seq.begin("mainnet:a");
    const watch = seq.watchKey();
    seq.reset();
    expect(a.isCurrent()).toBe(false);
    expect(watch()).toBe(false);
    // A remount (React StrictMode reuses refs) starts cleanly.
    const next = seq.begin("mainnet:a");
    expect(next.keyChanged).toBe(false);
    expect(next.isCurrent()).toBe(true);
  });

  it("watchKey survives refreshes of the same key but not a switch", () => {
    const seq = createFetchSequence();
    seq.begin("mainnet:a");
    const watch = seq.watchKey();
    seq.begin("mainnet:a");
    expect(watch()).toBe(true);
    seq.begin("mainnet:b");
    expect(watch()).toBe(false);
    // Coming back to the same account later doesn't revive it.
    seq.begin("mainnet:a");
    expect(watch()).toBe(false);
  });

  it("watchKey before any load is never current", () => {
    const seq = createFetchSequence();
    const watch = seq.watchKey();
    seq.begin("mainnet:a");
    expect(watch()).toBe(false);
  });
});
