import { describe, expect, it } from "vitest";
import { decodeDisplayableUtf8, isTransactionHashLikeMessage } from "../messageGuards.js";

const HASH_HEX = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const ascii = (s: string) => new TextEncoder().encode(s);

describe("isTransactionHashLikeMessage", () => {
  it("flags 32 raw bytes", () => {
    expect(isTransactionHashLikeMessage(new Uint8Array(32).fill(0xab))).toBe(true);
  });

  it.each([
    ["lowercase", HASH_HEX],
    ["uppercase", HASH_HEX.toUpperCase()],
    ["mixed case", HASH_HEX.slice(0, 32).toUpperCase() + HASH_HEX.slice(32)],
    ["0x-prefixed", `0x${HASH_HEX}`],
    ["0X-prefixed uppercase", `0X${HASH_HEX.toUpperCase()}`],
  ])("flags 64 ASCII hex chars (%s)", (_label, text) => {
    expect(isTransactionHashLikeMessage(ascii(text))).toBe(true);
  });

  it.each([
    ["63 hex chars", HASH_HEX.slice(0, 63)],
    ["65 hex chars", `${HASH_HEX}a`],
    ["0x + 63 hex chars", `0x${HASH_HEX.slice(0, 63)}`],
    ["0x + 65 hex chars", `0x${HASH_HEX}a`],
    ["64 chars, not all hex", `${HASH_HEX.slice(0, 63)}g`],
    ["64 chars of prose", "Sign in to example.com to prove you own this wallet. Nonce: 1234"],
    ["66 chars without 0x", `ab${HASH_HEX}`],
    ["short text", "Hello, Arch!"],
  ])("allows %s", (_label, text) => {
    expect(isTransactionHashLikeMessage(ascii(text))).toBe(false);
  });

  it("allows 31 and 33 raw bytes", () => {
    expect(isTransactionHashLikeMessage(new Uint8Array(31))).toBe(false);
    expect(isTransactionHashLikeMessage(new Uint8Array(33))).toBe(false);
  });

  it("allows 64 bytes that are not ASCII hex", () => {
    expect(isTransactionHashLikeMessage(new Uint8Array(64).fill(0xff))).toBe(false);
  });
});

describe("decodeDisplayableUtf8", () => {
  it("returns printable text, keeping tab / LF / CR", () => {
    expect(decodeDisplayableUtf8(ascii("a\tb\nc\r\nd ✓"))).toBe("a\tb\nc\r\nd ✓");
  });

  it.each([
    ["NUL", "a\u0000b"],
    ["BEL", "a\u0007b"],
    ["ESC", "a\u001bb"],
  ])("returns null for text containing %s", (_label, text) => {
    expect(decodeDisplayableUtf8(ascii(text))).toBeNull();
  });

  it("returns null for invalid UTF-8", () => {
    expect(decodeDisplayableUtf8(Uint8Array.of(0xc3, 0x28))).toBeNull();
  });
});
