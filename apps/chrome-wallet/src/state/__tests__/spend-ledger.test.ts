import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type SpendEntry,
  type SpendLedger,
  addSpend,
  isCounted,
  readLedger,
  readLegacyLedger,
  recentSpend,
  refundClaim,
  removeLegacyLedger,
} from "../spend-ledger";
import { stubExtensionStorage } from "./extension-realms";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T = 1_700_000_000_000;
const KEY = { origin: "https://app-a.example", asset: "arch", network: "mainnet" } as const;
const EMPTY: SpendLedger = { entries: [] };

const entry = (amount: string, over: Partial<SpendEntry> = {}): SpendEntry => ({ ...KEY, amount, ts: T, ...over });
const ledgerOf = (...entries: SpendEntry[]) => entries.reduce(addSpend, EMPTY);

describe("recentSpend", () => {
  it("sums one origin, asset and network", () => {
    const ledger = ledgerOf(
      entry("100"),
      entry("250"),
      entry("1000", { origin: "https://app-b.example" }),
      entry("1000", { network: "testnet4" }),
      entry("1000", { asset: "btc" }),
    );
    expect(recentSpend(ledger, KEY, T)).toBe(350n);
  });

  it("forgets a spend exactly 24 hours later", () => {
    const ledger = ledgerOf(entry("50"));
    expect(recentSpend(ledger, KEY, T + DAY - 1)).toBe(50n);
    expect(recentSpend(ledger, KEY, T + DAY)).toBe(0n);
  });

  it("is exact above MAX_SAFE_INTEGER", () => {
    expect(recentSpend(ledgerOf(entry("9007199254740993000"), entry("1")), KEY, T)).toBe(9007199254740993001n);
  });
});

describe("addSpend", () => {
  it("never loses a recent spend, however many a site makes", () => {
    let ledger = EMPTY;
    for (let i = 0; i < 2000; i++) ledger = addSpend(ledger, entry("1", { ts: T + i * 30_000, requestId: `r${i}` }));
    const now = T + 1999 * 30_000;
    expect(recentSpend(ledger, KEY, now)).toBe(2000n);
    expect(ledger.entries.length).toBeLessThan(160);
  });

  it("summing old entries never makes one expire early", () => {
    const ledger = ledgerOf(entry("5", { ts: T }), entry("7", { ts: T + 1000 }), entry("1", { ts: T + 5 * HOUR }));
    expect(ledger.entries).toHaveLength(2);
    expect(recentSpend(ledger, KEY, T + DAY)).toBe(13n);
  });

  it("counts a request once, unless what it spends differs", () => {
    const first = entry("40", { requestId: "r", claimId: "one" });
    const again = entry("40", { requestId: "r", claimId: "two", ts: T + 5 });
    let ledger = ledgerOf(first);
    expect(isCounted(ledger, again)).toBe(true);
    ledger = addSpend(ledger, again);
    expect(recentSpend(ledger, KEY, T + 5)).toBe(40n);

    const onTestnet = entry("40", { requestId: "r", network: "testnet4" });
    expect(isCounted(ledger, onTestnet)).toBe(false);
  });

  it("only the claim that approved a request last can refund it", () => {
    const ledger = ledgerOf(
      entry("40", { requestId: "r", claimId: "one" }),
      entry("40", { requestId: "r", claimId: "two" }),
    );
    expect(recentSpend(refundClaim(ledger, "one"), KEY, T)).toBe(40n);
    expect(recentSpend(refundClaim(ledger, "two"), KEY, T)).toBe(0n);
  });
});

describe("a ledger that can't be read", () => {
  const good = entry("40");
  it.each([
    ["null entries", { entries: null }],
    ["a string", "[]"],
    ["an array", []],
    ["one entry without an amount", { entries: [good, { ...good, amount: undefined }] }],
    ["a non-numeric amount", { entries: [{ ...good, amount: "lots" }] }],
    ["a negative amount", { entries: [{ ...good, amount: "-40" }] }],
    ["an unknown asset", { entries: [{ ...good, asset: "doge" }] }],
    ["no time", { entries: [{ ...good, ts: null }] }],
    ["an unreadable marker", { entries: [], incompleteUntil: "soon" }],
  ])("%s: unknown for a full window, then counts what was spent since", (_name, stored) => {
    let ledger = readLedger(stored, T);
    expect(recentSpend(ledger, KEY, T)).toBeNull();
    ledger = addSpend(ledger, entry("7", { ts: T + DAY - 1 }));
    expect(recentSpend(ledger, KEY, T + DAY - 1)).toBeNull();
    expect(recentSpend(ledger, KEY, T + DAY)).toBe(7n);
  });

  it("one that was never written means nothing was spent", () => {
    expect(recentSpend(readLedger(undefined, T), KEY, T)).toBe(0n);
  });
});

describe("the log of an older build", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is taken over with its entries and its marker, then removed", async () => {
    const { local } = stubExtensionStorage();
    local.data.arch_wallet_spend_log = [entry("40")];
    expect(recentSpend(await readLegacyLedger(T), KEY, T)).toBe(40n);

    local.data.arch_wallet_spend_log_incomplete_until = T + HOUR;
    expect(recentSpend(await readLegacyLedger(T), KEY, T)).toBeNull();

    await removeLegacyLedger();
    expect(local.data).toEqual({});
  });

  it.each([["null", null], ["text", "garbage"], ["an object", {}]])("that is damaged (%s) counts as unknown", async (_n, log) => {
    const { local } = stubExtensionStorage();
    local.data.arch_wallet_spend_log = log;
    expect(recentSpend(await readLegacyLedger(T), KEY, T)).toBeNull();
  });
});
