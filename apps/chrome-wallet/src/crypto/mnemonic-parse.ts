/**
 * Recovery-phrase paste handling: spaces, newlines, commas, numbered
 * lists, and length and checksum checks for every BIP-39 length.
 */
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

const WORD_SET = new Set(wordlist);

/** Every length BIP-39 allows. Wallets made here use 12; most others use 12 or 24. */
const PHRASE_LENGTHS = [12, 15, 18, 21, 24];
const MAX_WORDS = 24;

/** Split user-entered phrase text into lowercase BIP-39 candidate words. */
export function parseMnemonicWords(phrase: string): string[] {
  const cleaned = phrase
    .toLowerCase()
    .replace(/[,;]+/g, " ")
    .replace(/(^|[\s])\d+[.):\-]\s*/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return cleaned ? cleaned.split(" ") : [];
}

/** Normalize user-entered mnemonic text to a single space-separated phrase. */
export function normalizeMnemonicPhrase(phrase: string): string {
  return parseMnemonicWords(phrase).join(" ");
}

export function isBip39Word(word: string): boolean {
  return WORD_SET.has(word.toLowerCase());
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 99;
  const prev = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let diagonal = prev[0];
    prev[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const next = a[i - 1] === b[j - 1] ? diagonal : 1 + Math.min(diagonal, prev[i], prev[i - 1]);
      diagonal = prev[i];
      prev[i] = next;
    }
  }
  return prev[a.length];
}

/** Prefix matches first, then close typos from the English wordlist. */
export function suggestMnemonicWords(partial: string, limit = 5): string[] {
  const needle = partial.trim().toLowerCase();
  if (!needle) return [];
  const prefix = wordlist.filter((word) => word.startsWith(needle)).slice(0, limit);
  if (prefix.length > 0) return prefix;
  return wordlist
    .map((word) => ({ word, distance: editDistance(needle, word) }))
    .filter((entry) => entry.distance > 0 && entry.distance <= 2)
    .sort((a, b) => a.distance - b.distance || a.word.localeCompare(b.word))
    .slice(0, limit)
    .map((entry) => entry.word);
}

export interface MnemonicWordIssue {
  index: number;
  word: string;
  suggestions: string[];
}

export interface MnemonicAnalysis {
  words: string[];
  unknown: MnemonicWordIssue[];
  /** The next length a phrase can end at. */
  target: number;
  complete: boolean;
  valid: boolean;
  status: string;
}

/** Live feedback for the import field: count, unknown words, and validity. */
export function analyzeMnemonicInput(phrase: string): MnemonicAnalysis {
  const words = parseMnemonicWords(phrase);
  const unknown = words.flatMap((word, index) =>
    isBip39Word(word) ? [] : [{ index, word, suggestions: suggestMnemonicWords(word) }],
  );
  const target = PHRASE_LENGTHS.find((length) => length >= words.length) ?? MAX_WORDS;
  const lengthOk = words.length === target;
  const valid = lengthOk && unknown.length === 0 && validateMnemonic(words.join(" "), wordlist);
  let status: string;
  if (words.length === 0) status = "Enter your recovery phrase";
  else if (unknown.length > 0) status = unknown.length === 1 ? "1 word is not in the recovery word list" : `${unknown.length} words are not in the recovery word list`;
  else if (valid) status = `Looks good: ${words.length} words`;
  else if (words.length > MAX_WORDS) status = `${words.length} words is too many. A recovery phrase has ${MAX_WORDS} at most.`;
  else if (words.length === MAX_WORDS) status = "Those words don't form a valid recovery phrase. Check the order and spelling.";
  // The user may still be typing a longer phrase.
  else if (lengthOk) status = `These ${words.length} words don't form a valid recovery phrase. Check the order and spelling, or keep going if yours is longer.`;
  else status = `${words.length} of ${target} words`;
  return { words, unknown, target, complete: lengthOk, valid, status };
}

/** True iff `phrase` is a valid English recovery phrase of any BIP-39 length. */
export function validateMnemonicPhrase(phrase: string): boolean {
  return analyzeMnemonicInput(phrase).valid;
}
