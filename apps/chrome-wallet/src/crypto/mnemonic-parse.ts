/**
 * Recovery-phrase paste handling: spaces, newlines, commas, numbered
 * lists, and 12- or 24-word length checks. BIP-39 itself also accepts
 * 15/18/21-word phrases; this wallet does not.
 */
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

const WORD_SET = new Set(wordlist);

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
  target: 12 | 24;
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
  const target: 12 | 24 = words.length > 12 ? 24 : 12;
  const lengthOk = words.length === 12 || words.length === 24;
  const valid = lengthOk && unknown.length === 0 && validateMnemonic(words.join(" "), wordlist);
  let status: string;
  if (words.length === 0) status = "Enter your 12 or 24 word recovery phrase";
  else if (unknown.length > 0) status = unknown.length === 1 ? "1 word is not in the recovery word list" : `${unknown.length} words are not in the recovery word list`;
  else if (valid) status = `Looks good: ${words.length} words`;
  else if (lengthOk) status = "Those words don't form a valid recovery phrase. Check the order and spelling.";
  else status = `${words.length} of ${target} words`;
  return { words, unknown, target, complete: lengthOk, valid, status };
}

/** True iff `phrase` is a valid 12- or 24-word English recovery phrase. */
export function validateMnemonicPhrase(phrase: string): boolean {
  return analyzeMnemonicInput(phrase).valid;
}
