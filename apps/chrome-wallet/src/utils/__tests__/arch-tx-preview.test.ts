import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  ComputeBudget,
  type Instruction,
  PubkeyUtil,
  SanitizedMessageUtil,
  SystemInstruction,
  TOKEN_PROGRAM_ID,
} from "@arch-network/arch-sdk";
import { MAINNET_CONFIG } from "@arch/swap-engine";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { archMessageMismatch } from "../../prime/arch-message";
import { parseArchMessage } from "../arch-message-reader";
import { previewArchMessage } from "../arch-tx-preview";
import { bytesToHex, hexToBytes } from "../hex";

const key = (n: number) => new Uint8Array(32).fill(n);
const [ME, FRIEND, STRANGER, PROGRAM, MINT] = [key(7), key(8), key(9), key(10), key(11)];
const b58 = (k: Uint8Array) => bs58.encode(k);
const ABTC = hexToBytes(MAINNET_CONFIG.tokens.BTC!.mint);
const BLOCK = key(0xbb);

const tokenAccount = (mint: Uint8Array, owner: Uint8Array) =>
  Uint8Array.from(PubkeyUtil.getAssociatedTokenAddress(mint, owner, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID));
const u64 = (n: bigint) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
const token = (data: number[], ...accounts: Array<[Uint8Array, boolean?]>): Instruction => ({
  program_id: TOKEN_PROGRAM_ID,
  accounts: accounts.map(([pubkey, is_signer = false]) => ({ pubkey, is_signer, is_writable: !is_signer })),
  data: Uint8Array.from(data),
});
const openAccount = (payer: Uint8Array, mint: Uint8Array, owner: Uint8Array, address = tokenAccount(mint, owner)): Instruction => ({
  program_id: ASSOCIATED_TOKEN_PROGRAM_ID,
  accounts: [
    { pubkey: payer, is_signer: true, is_writable: true },
    { pubkey: address, is_signer: false, is_writable: true },
    { pubkey: owner, is_signer: false, is_writable: false },
    { pubkey: mint, is_signer: false, is_writable: false },
    { pubkey: key(0), is_signer: false, is_writable: false },
    { pubkey: TOKEN_PROGRAM_ID, is_signer: false, is_writable: false },
  ],
  data: Uint8Array.of(1),
});
const swap: Instruction = {
  program_id: PROGRAM,
  accounts: [{ pubkey: ME, is_signer: true, is_writable: true }],
  data: Uint8Array.of(1, 2, 3),
};

/** A real transaction, built and hashed by arch-sdk as a dapp would. */
function build(instructions: Instruction[], payer = ME) {
  const message = SanitizedMessageUtil.createSanitizedMessage(instructions, payer, BLOCK);
  if (typeof message === "string") throw new Error(message);
  return {
    hex: bytesToHex(SanitizedMessageUtil.serialize(message)),
    hash: new TextDecoder().decode(SanitizedMessageUtil.hash(message)),
  };
}
const preview = (instructions: Instruction[], payer = ME) =>
  previewArchMessage(build(instructions, payer).hex, b58(ME), "mainnet");

describe("the transaction behind the hash", () => {
  const { hex, hash } = build([SystemInstruction.transfer(ME, FRIEND, 5n)]);

  it("accepts the bytes arch-sdk hashed", () => {
    expect(archMessageMismatch(hex, hash)).toBeNull();
  });

  it("refuses another transaction, however close", () => {
    const other = build([SystemInstruction.transfer(ME, FRIEND, 6n)]);
    expect(archMessageMismatch(other.hex, hash)).toContain("doesn't match");
    expect(archMessageMismatch(`${hex}00`, hash)).toContain("doesn't match");
  });

  it.each([undefined, null, 5, "", "abc", "zz", hex.toUpperCase(), "00".repeat(10_241)])("refuses %s", (bytes) => {
    expect(archMessageMismatch(bytes, hash)).not.toBeNull();
  });

  it("won't parse bytes that are cut short, padded or lie about a count", () => {
    const bytes = hexToBytes(hex);
    expect(() => parseArchMessage(bytes)).not.toThrow();
    for (let length = 0; length < bytes.length; length++) {
      expect(() => parseArchMessage(bytes.subarray(0, length))).toThrow();
    }
    expect(() => parseArchMessage(Uint8Array.from([...bytes, 0]))).toThrow("extra bytes");
    const huge = Uint8Array.from(bytes);
    huge.set([0xff, 0xff, 0xff, 0xff], 3);
    expect(() => parseArchMessage(huge)).toThrow("cut short");
  });
});

describe("what a transaction does", () => {
  it("shows ARCH leaving, exactly, with its fee and block", () => {
    const p = preview([ComputeBudget.setComputeUnitLimit(200_000), SystemInstruction.transfer(ME, FRIEND, 1_234_500_000_001n)]);
    expect(p).toMatchObject({ complete: true, dangerous: false, problem: null, recentBlockhashHex: "bb".repeat(32) });
    expect(p.steps).toEqual([
      {
        title: "Send ARCH",
        tone: "out",
        amount: { text: "1,234.500000001", symbol: "ARCH", asset: "ARCH", units: 1_234_500_000_001n, decimals: 9 },
        rows: [{ label: "To", address: b58(FRIEND) }],
      },
    ]);
    expect(p.fee).toEqual({ feeLamports: 5_000n, feePayer: b58(ME) });
  });

  it("names a known token and the person behind a token account being opened", () => {
    const p = preview([
      openAccount(ME, ABTC, FRIEND),
      token([3, ...u64(150_000n)], [tokenAccount(ABTC, ME)], [tokenAccount(ABTC, FRIEND)], [ME, true]),
    ]);
    expect(p.complete).toBe(true);
    expect(p.steps[0]).toMatchObject({ title: "Open an account for aBTC", rows: [{ label: "For", address: b58(FRIEND) }] });
    expect(p.steps[1]).toMatchObject({
      title: "Send aBTC",
      tone: "out",
      amount: { text: "0.0015", symbol: "aBTC" },
      rows: [{ label: "To", address: b58(FRIEND) }],
    });
  });

  it("shows tokens arriving from a co-signer", () => {
    const p = preview([
      token([3, ...u64(1n)], [tokenAccount(ABTC, FRIEND)], [tokenAccount(ABTC, ME)], [FRIEND, true]),
      SystemInstruction.transfer(ME, FRIEND, 1n),
    ]);
    expect(p.steps[0]).toMatchObject({ title: "Receive aBTC", tone: "in", amount: { text: "0.00000001" } });
    expect(p.fee?.feeLamports).toBe(10_000n);
  });

  it("never guesses an unknown token's name or decimals", () => {
    const [from, to] = [key(20), key(21)];
    const plain = preview([token([3, ...u64(5_000_000n)], [from], [to], [ME, true])]);
    expect(plain.steps[0]).toMatchObject({ title: "Send tokens", tone: "out", amount: { text: "5,000,000", raw: true } });
    // Here the Token program itself checks the decimals.
    const checked = preview([token([12, ...u64(5_000_000n), 6], [from], [MINT], [to], [ME, true])]);
    expect(checked.steps[0]!.amount).toEqual({ text: "5", units: 5_000_000n, decimals: 6 });
    expect(checked.steps[0]!.rows).toContainEqual({ label: "Unknown token", address: b58(MINT) });
  });

  it("adds up what leaves, however many steps it is split into", () => {
    const sendAbtc = (n: bigint) => token([3, ...u64(n)], [tokenAccount(ABTC, ME)], [tokenAccount(ABTC, FRIEND)], [ME, true]);
    const p = preview([
      SystemInstruction.transfer(ME, FRIEND, 1_000_000_000n),
      sendAbtc(1n),
      SystemInstruction.transfer(ME, STRANGER, 500_000_000n),
      sendAbtc(2n),
      token([3, ...u64(4n)], [key(20)], [key(21)], [ME, true]),
      token([3, ...u64(5n)], [key(22)], [key(23)], [ME, true]),
    ]);
    expect(p.leaving.map((a) => `${a.text} ${a.symbol ?? "?"}`)).toEqual(["1.5 ARCH", "0.00000003 aBTC", "4 ?", "5 ?"]);
  });

  it("counts a spender taking from this account's tokens as leaving it", () => {
    const p = preview([
      token([3, ...u64(1n)], [tokenAccount(ABTC, ME)], [tokenAccount(ABTC, STRANGER)], [STRANGER, true]),
      SystemInstruction.transfer(ME, FRIEND, 1n),
    ]);
    expect(p.steps[0]!.tone).toBe("out");
  });

  it.each([
    ["a spending permission", token([4, ...u64(9n)], [tokenAccount(ABTC, ME)], [STRANGER], [ME, true]), "Let another account spend your aBTC"],
    ["a new token owner", token([6, 2, 1, ...STRANGER], [tokenAccount(ABTC, ME)], [ME, true]), "Give away control of a token account"],
    ["the whole account", SystemInstruction.assign(ME, PROGRAM), "Hand your account to a program"],
  ])("flags giving away %s", (_name, instruction, title) => {
    const p = preview([instruction]);
    expect(p).toMatchObject({ complete: true, dangerous: true });
    expect(p.steps[0]).toMatchObject({ title, tone: "danger" });
  });
});

describe("what the wallet can't read", () => {
  const send = SystemInstruction.transfer(ME, FRIEND, 1n);

  it("is never complete with an unknown program among known steps", () => {
    const p = preview([send, swap]);
    expect(p.complete).toBe(false);
    expect(p.steps.map((s) => s.tone)).toEqual(["out", "unread"]);
    expect(p.steps[1]!.rows).toEqual([{ label: "Program", address: b58(PROGRAM) }]);
  });

  it("names an Arch Prime program without claiming to read it", () => {
    const vaults = hexToBytes("a1bf14cb9e197c446e0b10a9a732524f89dd2b13bd4c3dbd6b5ddcda242178e5");
    const p = preview([{ ...swap, program_id: vaults }]);
    expect(p.complete).toBe(false);
    expect(p.steps[0]).toMatchObject({ title: "Use Arch Prime vaults", tone: "unread" });
  });

  it.each([
    ["a known program's other instructions", SystemInstruction.signInput(0, ME)],
    ["trailing bytes", token([3, ...u64(1n), 0], [key(20)], [key(21)], [ME, true])],
    ["extra accounts", token([3, ...u64(1n)], [key(20)], [key(21)], [ME, true], [key(22)])],
    ["missing accounts", token([3, ...u64(1n)], [key(20)], [ME, true])],
    ["short data", token([3, 1], [key(20)], [key(21)], [ME, true])],
    ["no data", token([], [ME, true])],
    // The fee payer would pay for it, though it names no account.
    ["an unknown compute setting", { program_id: COMPUTE_BUDGET_PROGRAM_ID, accounts: [], data: Uint8Array.of(3, 0, 0, 0, 9, 9, 9, 9) }],
    ["a token account that isn't its owner's", openAccount(ME, ABTC, FRIEND, key(30))],
  ])("treats %s as unreadable", (_name, instruction) => {
    const p = preview([instruction]);
    expect(p.steps[0]!.tone).toBe("unread");
    expect(p.complete).toBe(false);
  });

  it("reads past a co-signer's step that doesn't name this account, which can't touch it", () => {
    const theirs = { ...swap, accounts: [{ pubkey: STRANGER, is_signer: true, is_writable: true }] };
    const p = preview([send, theirs]);
    expect(p.complete).toBe(true);
    expect(p.steps[1]).toEqual({
      title: "A step that doesn't use your account",
      tone: "neutral",
      rows: [{ label: "Program", address: b58(PROGRAM) }],
    });
    // Naming one of its token accounts is enough to be in doubt.
    const near = { ...theirs, accounts: [...theirs.accounts, { pubkey: tokenAccount(ABTC, ME), is_signer: false, is_writable: true }] };
    expect(preview([send, near]).complete).toBe(false);
  });

  it("doesn't trust a recipient's name from a malformed account opening", () => {
    const fake = tokenAccount(ABTC, STRANGER);
    const p = preview([
      openAccount(ME, ABTC, FRIEND, fake),
      token([3, ...u64(1n)], [tokenAccount(ABTC, ME)], [fake], [ME, true]),
    ]);
    expect(p.steps[1]!.rows).toEqual([{ label: "To token account", address: b58(fake) }]);
  });

  it("isn't complete when this account doesn't sign, or nothing happens", () => {
    expect(preview([SystemInstruction.transfer(FRIEND, STRANGER, 1n)], FRIEND)).toMatchObject({
      complete: false,
      problem: "This account isn't one of the transaction's signers.",
    });
    expect(preview([ComputeBudget.setComputeUnitLimit(1)])).toMatchObject({ complete: false, steps: [] });
  });
});

describe("steps that would cost this account its ARCH", () => {
  const u32 = (n: number) => [n, 0, 0, 0];
  const system = (data: number[], ...accounts: Uint8Array[]): Instruction => ({
    program_id: key(0),
    accounts: accounts.map((pubkey) => ({ pubkey, is_signer: pubkey !== STRANGER, is_writable: true })),
    data: Uint8Array.from(data),
  });

  it.each([68n, 0n, 1n])("warns about giving this account %s bytes of data", (space) => {
    // With 68, anyone can then open it as a nonce account of theirs and withdraw from it.
    expect(preview([system([...u32(4), ...u64(space)], ME)])).toMatchObject({ dangerous: true, steps: [{ tone: "danger", title: "Lock your account" }] });
    expect(preview([system([...u32(0), ...u64(1n), ...u64(space), ...key(0)], FRIEND, ME)]).dangerous).toBe(true);
    expect(preview([system([...u32(0), ...u64(1n), ...u64(space), ...PROGRAM], FRIEND, ME)]).dangerous).toBe(true);
  });

  it("warns about closing a token account to someone else, whatever it holds", () => {
    const close = (to: Uint8Array, account = tokenAccount(ABTC, ME)) => preview([token([9], [account], [to], [ME, true])]);
    expect(close(STRANGER)).toMatchObject({ dangerous: true, steps: [{ rows: [{}, { label: "Its ARCH goes to", address: b58(STRANGER) }] }] });
    // The wallet doesn't know this one, which could be wrapped ARCH.
    expect(close(STRANGER, key(12)).dangerous).toBe(true);
    expect(close(ME)).toMatchObject({ complete: true, dangerous: false });
    // Someone else can hold the right to close this account's.
    expect(preview([token([9], [tokenAccount(ABTC, ME)], [STRANGER], [FRIEND, true]), SystemInstruction.transfer(ME, FRIEND, 1n)]).dangerous).toBe(true);
  });
});
