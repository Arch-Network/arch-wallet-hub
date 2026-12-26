import { describe, expect, it } from "vitest";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import {
  analyzeMnemonicInput,
  normalizeMnemonicPhrase,
  parseMnemonicWords,
  suggestMnemonicWords,
  validateMnemonicPhrase,
} from "../mnemonic-parse";
import { deriveLocalTaprootAccount } from "../local-derivation";

const TWELVE =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const TWENTY_FOUR =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

describe("parseMnemonicWords", () => {
  it("accepts spaces, newlines, tabs, uppercase, and extra whitespace", () => {
    expect(parseMnemonicWords("  ABANDON\tabandon\n abandon  " + TWELVE.split(" ").slice(3).join(" "))).toEqual(
      TWELVE.split(" "),
    );
    expect(normalizeMnemonicPhrase(`\n${TWELVE.toUpperCase()}\n`)).toBe(TWELVE);
  });

  it("accepts comma-separated and semicolon-separated pastes", () => {
    expect(normalizeMnemonicPhrase(TWELVE.split(" ").join(", "))).toBe(TWELVE);
    expect(normalizeMnemonicPhrase(TWELVE.split(" ").join("; "))).toBe(TWELVE);
  });

  it("accepts numbered lists", () => {
    const dotted = TWELVE.split(" ")
      .map((word, i) => `${i + 1}. ${word}`)
      .join(" ");
    const paren = TWELVE.split(" ")
      .map((word, i) => `${i + 1}) ${word}`)
      .join("\n");
    const lines = TWELVE.split(" ")
      .map((word, i) => `${i + 1}. ${word}`)
      .join("\n");
    expect(normalizeMnemonicPhrase(dotted)).toBe(TWELVE);
    expect(normalizeMnemonicPhrase(paren)).toBe(TWELVE);
    expect(normalizeMnemonicPhrase(lines)).toBe(TWELVE);
  });
});

describe("validateMnemonicPhrase", () => {
  it("accepts valid 12-word and 24-word phrases", () => {
    expect(validateMnemonicPhrase(TWELVE)).toBe(true);
    expect(validateMnemonicPhrase(TWENTY_FOUR)).toBe(true);
    expect(validateMnemonicPhrase(TWELVE.split(" ").join(", "))).toBe(true);
  });

  it("rejects 15-word phrases even when BIP-39 checksum is valid", () => {
    const fifteen = generateMnemonic(wordlist, 160);
    expect(fifteen.split(" ")).toHaveLength(15);
    expect(validateMnemonicPhrase(fifteen)).toBe(false);
  });

  it("reports live counts and unknown words", () => {
    expect(analyzeMnemonicInput("abandon abandon abandon").status).toBe("3 of 12 words");
    expect(analyzeMnemonicInput(TWELVE).status).toBe("Looks good: 12 words");
    const bad = analyzeMnemonicInput("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon aboot");
    expect(bad.unknown).toHaveLength(1);
    expect(bad.unknown[0]?.suggestions).toContain("about");
    expect(suggestMnemonicWords("aban")[0]).toBe("abandon");
  });
});

describe("optional passphrase", () => {
  it("changes the derived address when a passphrase is provided", () => {
    const plain = deriveLocalTaprootAccount(TWELVE, "mainnet");
    const extra = deriveLocalTaprootAccount(TWELVE, "mainnet", "extra-secret");
    expect(extra.btcAddress).not.toBe(plain.btcAddress);
    expect(extra.publicKeyHex).not.toBe(plain.publicKeyHex);
  });
});
