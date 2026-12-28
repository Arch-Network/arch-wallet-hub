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

const repeat = (count: number) => Array(count).fill("abandon").join(" ");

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

  it.each([[12, 128], [15, 160], [18, 192], [21, 224], [24, 256]])("accepts a %i-word phrase", (count, bits) => {
    const phrase = generateMnemonic(wordlist, bits);
    expect(phrase.split(" ")).toHaveLength(count);
    expect(validateMnemonicPhrase(phrase)).toBe(true);
    expect(analyzeMnemonicInput(phrase).status).toBe(`Looks good: ${count} words`);
  });

  // "abandon" repeated never has a valid checksum at these lengths.
  it.each([12, 15, 18, 21, 24])("rejects %i words with a bad checksum", (count) => {
    expect(validateMnemonicPhrase(repeat(count))).toBe(false);
  });

  it.each([11, 13, 14, 16, 17, 19, 20, 22, 23, 25, 27])("rejects a %i-word phrase", (count) => {
    expect(analyzeMnemonicInput(repeat(count))).toMatchObject({ complete: false, valid: false });
  });

  it.each([[1, 12], [11, 12], [13, 15], [16, 18], [20, 21], [23, 24]])("counts %i words toward %i", (count, target) => {
    const analysis = analyzeMnemonicInput(repeat(count));
    expect(analysis.target).toBe(target);
    expect(analysis.status).toBe(`${count} of ${target} words`);
  });

  it("lets a longer phrase continue past a shorter length, and stops at 24", () => {
    expect(analyzeMnemonicInput(repeat(15)).status).toContain("keep going if yours is longer");
    expect(analyzeMnemonicInput(repeat(24)).status).not.toContain("keep going");
    expect(analyzeMnemonicInput(repeat(25)).status).toBe("25 words is too many. A recovery phrase has 24 at most.");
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
