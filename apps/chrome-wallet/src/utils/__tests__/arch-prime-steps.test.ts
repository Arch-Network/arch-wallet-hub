/**
 * `fixtures/arch-prime-transactions.json` holds transactions made by Arch
 * Prime's own code (arch-prime `packages/sdk/src`): its instruction builders
 * and transaction compiler, and unsigned quotes its market maker served
 * (`packages/sdk/test/fixtures/router`). The account is 32 bytes of 1, the
 * other party 32 bytes of 2. The names starting with "bad" are the same
 * builders told to pay, or pay for, the other party.
 */
import { PubkeyUtil, SanitizedMessageUtil } from "@arch-network/arch-sdk";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import type { NetworkId } from "../../state/types";
import { parseArchMessage } from "../arch-message-reader";
import { archSpendLamports } from "../arch-spend";
import { type ArchTxPreview, type PreviewAmount, previewArchMessage } from "../arch-tx-preview";
import { tokenAccountOf } from "../arch-tx-step";
import { bytesToHex, hexToBytes } from "../hex";
import { listKnownTokens, lookupKnownToken } from "../known-tokens";
import { ownNonceAccount } from "../nonce-account";
import transactions from "./fixtures/arch-prime-transactions.json";

const ME = bs58.encode(new Uint8Array(32).fill(1));
const OTHER = bs58.encode(new Uint8Array(32).fill(2));
const NOWHERE = Array.from({ length: 32 }, () => 0x77);

type Name = keyof typeof transactions;
const names = Object.keys(transactions) as Name[];
const good = names.filter((name) => !name.startsWith("bad"));
const bad = names.filter((name) => name.startsWith("bad"));
const read = (name: Name, hex = transactions[name].hex) => previewArchMessage(hex, ME, transactions[name].network as NetworkId);

type Message = ReturnType<typeof parseArchMessage>;
/** The transaction with something about it changed. */
function changed(name: Name, change: (message: Message) => void): string {
  const message = parseArchMessage(hexToBytes(transactions[name].hex));
  change(message);
  const bytes = (key: number[]) => Uint8Array.from(key);
  return bytesToHex(
    SanitizedMessageUtil.serialize({
      header: message.header,
      account_keys: message.account_keys.map(bytes),
      recent_blockhash: bytes(message.recent_blockhash),
      instructions: message.instructions.map((ix) => ({ ...ix, data: bytes(ix.data) })),
    }),
  );
}

const words = ({ bound, text, open, symbol, later }: PreviewAmount) =>
  [bound === "min" && "at least", bound === "max" && "up to", text, !open && symbol, later].filter(Boolean).join(" ");
function describePreview(p: ArchTxPreview): string {
  const total = (label: string, amounts: PreviewAmount[]) => (amounts.length > 0 ? [`  ${label}: ${amounts.map(words).join("; ")}`] : []);
  return [
    ...p.steps.flatMap((s) => [
      `- [${s.tone}] ${s.title}${s.amount ? `: ${words(s.amount)}` : ""}${s.gets ? ` -> ${words(s.gets)}` : ""}`,
      ...s.rows.map((row) => `    ${row.label} ${row.address}`),
      ...(s.note ? [`    (${s.note})`] : []),
    ]),
    ...total("leaves", p.leaving),
    ...total("gets", p.arriving),
    ...total("owes", p.owing),
  ].join("\n");
}

describe("transactions Arch Prime makes", () => {
  it("are read as this", async () => {
    const text = names.map((name) => `${name} (${transactions[name].network})\n${describePreview(read(name))}`).join("\n\n");
    await expect(`${text}\n`).toMatchFileSnapshot("fixtures/arch-prime-previews.txt");
  });

  it.each(good)("reads all of: %s", (name) => {
    const p = read(name);
    expect(p).toMatchObject({ complete: true, problem: null });
    // Naming a trading key is the one thing Arch Prime asks for that hands something over.
    expect(p.dangerous).toBe(name.startsWith("perps start"));
  });

  it.each(bad)("flags: %s", (name) => {
    const p = read(name);
    expect(p).toMatchObject({ complete: true, dangerous: true });
    expect(p.arriving).toEqual([]);
    expect(p.leaving).toHaveLength(1);
  });

  it("knows which transactions run under the account's counter", () => {
    expect(read("send ARCH").nonceAccount).toBe(ownNonceAccount(ME));
    expect(read("first send ARCH").nonceAccount).toBeNull();
    expect(read("send ARCH under a sponsored counter").nonceAccount).not.toBe(ownNonceAccount(ME));
  });
});

describe("what depends on settings on chain", () => {
  it("doesn't call the amount borrowed the whole debt", () => {
    // clend `borrow.rs` adds the market's origination fee to it.
    for (const name of ["lend: borrow", "boost open", "leverage open"] as const) {
      expect(read(name).owing).toMatchObject([{ bound: "min" }]);
    }
  });

  it("says a queued withdrawal can end with the shares back", () => {
    expect(read("vault redeem queued").steps[0]!.note).toContain("you get your primeBTC back");
    expect(read("vault redeem now").steps[0]!.note).toBeUndefined();
  });
});

describe("what the wallet won't be fooled by", () => {
  it.each(good.filter((name) => read(name).arriving.length > 0))("promises nothing that would go elsewhere: %s", (name) => {
    for (const { asset, symbol } of read(name).arriving) {
      const mine = tokenAccountOf(asset!, ME);
      const hex = changed(name, ({ account_keys: keys }) => {
        const at = keys.findIndex((key) => bs58.encode(Uint8Array.from(key)) === mine);
        expect(at, `${symbol} account`).toBeGreaterThan(-1);
        keys[at] = NOWHERE;
      });
      const p = read(name, hex);
      expect(p.arriving.map((amount) => amount.asset)).not.toContain(asset);
    }
  });

  it.each(names)("reads nothing from data of another length: %s", (name) => {
    const { instructions } = parseArchMessage(hexToBytes(transactions[name].hex));
    const whole = describePreview(read(name));
    instructions.forEach((_, i) => {
      for (const change of [(data: number[]) => data.slice(0, -1), (data: number[]) => [...data, 0]]) {
        const p = read(name, changed(name, (message) => {
          message.instructions[i]!.data = change(message.instructions[i]!.data);
        }));
        // An empty account-opening is the one shorter form a program takes.
        if (p.complete) expect(describePreview(p)).toBe(whole);
      }
    });
  });

  it.each(names)("reads nothing from another program: %s", (name) => {
    const { instructions, account_keys: keys } = parseArchMessage(hexToBytes(transactions[name].hex));
    const own = new Set(instructions.filter((ix) => ix.accounts.some((at) => bs58.encode(Uint8Array.from(keys[at]!)) === ME)).map((ix) => ix.program_id_index));
    for (const program of own) {
      const p = read(name, changed(name, (message) => {
        // A new key, as the old one may also be passed as an account.
        message.account_keys.push(NOWHERE);
        message.header.num_readonly_unsigned_accounts += 1;
        for (const ix of message.instructions) if (ix.program_id_index === program) ix.program_id_index = message.account_keys.length - 1;
      }));
      expect(p.complete).toBe(false);
    }
  });

  it("isn't complete for any account but the one it was made for", () => {
    for (const name of good) {
      expect(previewArchMessage(transactions[name].hex, OTHER, transactions[name].network as NetworkId).complete).toBe(false);
    }
  });

  it("doesn't read a vault, market or exchange that isn't Arch Prime's", () => {
    const swapKey = (name: Name, hex: string) =>
      read(name, changed(name, ({ account_keys: keys }) => {
        const at = keys.findIndex((key) => bytesToHex(Uint8Array.from(key)) === hex);
        expect(at).toBeGreaterThan(-1);
        keys[at] = NOWHERE;
      }));
    expect(swapKey("vault mint", lookupKnownToken("a5a8683f428935ac46055c8708e95f3c9c139639419015a9702441b19ed81b04", "mainnet")!.mintHex).complete).toBe(false);
    expect(swapKey("lend: borrow", "ec1c698edee39cad5dfcb5d71671609adb269fada81985a5506e858db620d9a1").complete).toBe(false);
    expect(swapKey("perps withdraw mainnet", "990e99f14585dd86e77370d39821a3eb66aaa9a296d8be75cfe873210c231be9").complete).toBe(false);
    expect(swapKey("limit order buy mainnet", "28b75202a29e677e20f2f32ade170a82eea56ae324dd5915809029e352ca554b").complete).toBe(false);
  });

  it("doesn't read a name registration that names its own settings, price list or a longer term than is sold", () => {
    const name = "name: register and show";
    const change = (edit: (register: Message["instructions"][number], message: Message) => void) =>
      read(name, changed(name, (message) => {
        const register = message.instructions.find((ix) => ix.data[0] === 1 && ix.accounts.length === 9)!;
        edit(register, message);
      }));
    for (const at of [1, 4]) {
      expect(change(({ accounts }, { account_keys: keys }) => { keys[accounts[at]!] = NOWHERE; }).complete).toBe(false);
    }
    expect(change(({ data }) => { data.splice(-8, 8, 10, 0, 0, 0, 0, 0, 0, 0); }).complete).toBe(true);
    expect(change(({ data }) => { data.splice(-8, 8, 11, 0, 0, 0, 0, 0, 0, 0); }).complete).toBe(false);
  });

  it("doesn't leave the account's counter for someone else to open", () => {
    for (const name of ["first send ARCH", "first send ARCH, part-funded counter"] as const) {
      const without = changed(name, (message) => {
        message.instructions = message.instructions.filter((ix) => ix.data[0] !== 11);
      });
      expect(without).not.toBe(transactions[name].hex);
      expect(read(name, without).complete).toBe(false);
    }
  });

  it("shows where a bridged Bitcoin withdrawal goes", () => {
    const name = "withdraw aUSD to Base";
    const to = (destination: number[]) =>
      read(name, changed(name, ({ instructions }) => {
        const { data } = instructions.find((ix) => ix.data[0] === 19)!;
        data.splice(9, 4, 22, 0, 0, 0);
        data.splice(13, 65, 35, ...destination, ...Array(64 - destination.length).fill(0));
      }));
    const script = [0, 20, ...hexToBytes("751e76e8199196d454941c45d1b3a323f1433bd6")];
    expect(to([22, ...script]).steps[0]).toMatchObject({
      title: "Withdraw aUSD to Bitcoin",
      rows: [{ label: "To Bitcoin address", address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" }],
    });
    expect(to([23, ...script]).complete).toBe(false);
    expect(to([22, ...script, 1]).complete).toBe(false);
  });

  it("doesn't take a Mainnet program for its own on Testnet, or the other way round", () => {
    for (const name of good) {
      const other: NetworkId = transactions[name].network === "mainnet" ? "testnet4" : "mainnet";
      const p = previewArchMessage(transactions[name].hex, ME, other);
      if (p.complete) expect(name).toMatch(/^(first )?send ARCH|^send aUSD|^quote/);
    }
  });

  it("warns about a swap with no minimum", () => {
    const p = read("pool swap", changed("pool swap", ({ instructions }) => instructions.at(-1)!.data.fill(0, 16, 24)));
    expect(p.steps[0]!.note).toContain("no minimum");
    expect(p.arriving).toEqual([]);
  });

  it("doesn't net two tokens that share a name", () => {
    const [a, b] = listKnownTokens("testnet4").filter((token) => token.symbol === "aBTC");
    expect(a!.mintHex).not.toBe(b!.mintHex);
    const name = "router swap testnet";
    const p = read(name, changed(name, ({ account_keys: keys }) => {
      const mint = (symbol: string) => read(name)[symbol === "aUSD" ? "leaving" : "arriving"][0]!.asset!;
      for (const [symbol, token] of [["aUSD", a!], ["primeBTC", b!]] as const) {
        for (const [from, to] of [[mint(symbol), token.mintBase58], [tokenAccountOf(mint(symbol), ME), tokenAccountOf(token.mintBase58, ME)]]) {
          keys[keys.findIndex((key) => bs58.encode(Uint8Array.from(key)) === from)] = Array.from(bs58.decode(to!));
        }
      }
    }));
    expect(p.leaving.map((amount) => amount.asset)).toEqual([a!.mintBase58]);
    expect(p.arriving.map((amount) => amount.asset)).toEqual([b!.mintBase58]);
  });
});

it("derives the account's counter as the chain does", () => {
  // `sha256(base ‖ seed ‖ owner)`, unlike a program address.
  expect(ownNonceAccount(ME)).not.toBe(bs58.encode(Uint8Array.from(PubkeyUtil.findProgramAddress([bs58.decode(ME)], new Uint8Array(32))[0])));
  const { account_keys: keys } = parseArchMessage(hexToBytes(transactions["first send ARCH"].hex));
  expect(keys.map((key) => bs58.encode(Uint8Array.from(key)))).toContain(ownNonceAccount(ME));
});

describe("what the daily ARCH spend cap counts", () => {
  /** `archSpendLamports` reads on its own, so it must never find a cost the preview disagrees with. */
  const agrees = (hex: string, network: NetworkId) => {
    const spend = archSpendLamports(hex, ME);
    if (spend === null) return null;
    const p = previewArchMessage(hex, ME, network);
    expect(p).toMatchObject({ complete: true, dangerous: false, arriving: [], owing: [] });
    expect(p.leaving.every(({ asset, open, bound }) => asset === "ARCH" && !open && !bound)).toBe(true);
    const fee = p.fee!.feePayer === ME ? p.fee!.feeLamports : 0n;
    expect(spend).toBe((p.leaving[0]?.units ?? 0n) + fee);
    return spend;
  };

  it("is Arch Prime's plain ARCH sends and nothing else it builds", () => {
    const counted = names.filter((name) => agrees(transactions[name].hex, transactions[name].network as NetworkId) !== null);
    expect(counted).toEqual(["send ARCH", "send ARCH under a sponsored counter"]);
    expect(agrees(transactions["send ARCH"].hex, "mainnet")).toBe(2_500_000_000n + 5_000n);
  });

  it("is nothing for an account that doesn't sign", () => {
    expect(archSpendLamports(transactions["send ARCH"].hex, OTHER)).toBeNull();
    expect(archSpendLamports("0102", ME)).toBeNull();
  });
});

describe("PropAMM spot fees", () => {
  const treasury = "Ajs6FyNz5fxoMf9uZ7wshBv5NgMvEVKAAHUzy6VycSBv";
  const terms = [4, 0, ...bs58.decode(treasury)];
  type Ix = Message["instructions"][number];

  function sale(edit?: (fee: Ix) => void) {
    const name = "maker sell";
    return read(name, changed(name, ({ account_keys: keys, instructions, header }) => {
      const trade = instructions[instructions.length - 1]!;
      const mint = trade.accounts[8]!;
      const destination = tokenAccountOf(bs58.encode(Uint8Array.from(keys[mint]!)), treasury);
      // Insert the treasury ATA before the read-only programs.
      const at = keys.length - header.num_readonly_unsigned_accounts;
      keys.splice(at, 0, Array.from(bs58.decode(destination)));
      for (const ix of instructions) {
        if (ix.program_id_index >= at) ix.program_id_index++;
        ix.accounts = ix.accounts.map(i => i >= at ? i + 1 : i);
      }
      const gross = new Uint8Array(8);
      new DataView(gross.buffer).setBigUint64(0, 100_040n, true);
      const fee = {
        program_id_index: trade.program_id_index,
        accounts: [trade.accounts[2]!, mint, trade.accounts[6]!, at, trade.accounts[10]!],
        data: [12, ...gross, ...terms],
      };
      edit?.(fee);
      instructions.splice(instructions.length - 1, 0, fee);
    }));
  }

  it("adds the rounded-down fee to the net sale and keeps the receive floor", () => {
    const p = sale();
    expect(p.complete).toBe(true);
    expect(p.steps).toContainEqual(expect.objectContaining({ title: "Swap fee (0.04%)", amount: expect.objectContaining({ units: 40n }) }));
    expect(p.leaving.map(words)).toEqual(["0.0010004 aBTC"]);
    expect(p.arriving.map(words)).toEqual(["at least 89 aUSD"]);
  });

  it("keeps the warning for unexpected fee accounts, rates or bytes", () => {
    for (let i = 0; i < 5; i++) {
      expect(sale(ix => { ix.accounts[i] = ix.program_id_index; }).complete).toBe(false);
    }
    expect(sale(ix => { ix.data[11] ^= 1; }).complete).toBe(false);
    expect(sale(ix => { ix.data[9] = 0; }).complete).toBe(false);
    expect(sale(ix => { ix.data.splice(9, 2, 16, 39); }).complete).toBe(false);
    expect(sale(ix => ix.data.pop()).complete).toBe(false);
    expect(sale(ix => ix.data.push(0)).complete).toBe(false);
  });

  function order(name: "limit order buy mainnet" | "limit order sell mainnet", trailer = terms) {
    return read(name, changed(name, ({ instructions }) => {
      const ix = instructions.find(i => i.data[0] === 7)!;
      ix.data[0] = 13;
      ix.data.push(...trailer);
    }));
  }

  it("discloses the fee on fill without charging it twice or changing the ARCH allowance", () => {
    for (const [name, fee] of [["limit order buy mainnet", "0.04 aUSD"], ["limit order sell mainnet", "0.0000004 aBTC"]] as const) {
      const p = order(name);
      expect(p.complete).toBe(true);
      expect(p.steps[0].note).toContain(`On fill, the swap fee of ${fee} (0.04%)`);
      expect(p.leaving).toEqual(read(name).leaving);
      expect(p.arriving).toEqual(read(name).arriving);
    }
  });

  it("requires the exact fee terms and treasury on a fee-bearing order", () => {
    for (const trailer of [[], [...terms, 0], [4, 0, ...NOWHERE]]) {
      expect(order("limit order buy mainnet", trailer).complete).toBe(false);
    }
  });
});
