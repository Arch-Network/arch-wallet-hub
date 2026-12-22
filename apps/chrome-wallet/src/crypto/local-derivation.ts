/**
 * BIP-39 phrase handling and BIP-86 Taproot key derivation. Kept apart
 * from signing (local-seed.ts) because the wallet store, and with it the
 * service worker, needs addresses but never signs; the signing side pulls
 * in bip322-js.
 */
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { HDKey } from "@scure/bip32";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import type { LocalAccountKey, NetworkId } from "../state/types";
import { bitcoinTaprootAccount } from "./turnkey-material";
import { deriveArchAccountAddress } from "../utils/arch-address";
import { bytesToHex } from "../utils/hex";

bitcoin.initEccLib(ecc);

/** Normalize user-entered mnemonic text (trim, collapse whitespace, lowercase). */
export function normalizeMnemonicPhrase(phrase: string): string {
  return phrase.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Generate a fresh 12-word (128-bit entropy) BIP-39 English mnemonic. */
export function generateMnemonic12(): string {
  return generateMnemonic(wordlist, 128);
}

/** True iff `phrase` is a valid BIP-39 English mnemonic (12 or 24 words, valid checksum). */
export function validateMnemonicPhrase(phrase: string): boolean {
  const normalized = normalizeMnemonicPhrase(phrase);
  if (!normalized) return false;
  return validateMnemonic(normalized, wordlist);
}

export function rootFromMnemonic(mnemonic: string): HDKey {
  const normalized = normalizeMnemonicPhrase(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid BIP-39 recovery phrase");
  }
  return HDKey.fromMasterSeed(mnemonicToSeedSync(normalized));
}

export function deriveTaprootChild(root: HDKey, network: NetworkId): {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  internalPubkey: Uint8Array;
  btcAddress: string;
  outputPubkey: Uint8Array;
} {
  const spec = bitcoinTaprootAccount(network);
  const child = root.derive(spec.path);
  if (!child.privateKey || !child.publicKey) {
    throw new Error(`Failed to derive Taproot key at ${spec.path}`);
  }
  const internalPubkey = child.publicKey.subarray(1, 33);
  const btcNetwork =
    network === "mainnet" ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
  const p2tr = bitcoin.payments.p2tr({
    internalPubkey: Buffer.from(internalPubkey),
    network: btcNetwork,
  });
  if (!p2tr.address || !p2tr.pubkey) {
    throw new Error("Failed to derive P2TR address");
  }
  return {
    privateKey: child.privateKey,
    publicKey: child.publicKey,
    internalPubkey,
    btcAddress: p2tr.address,
    outputPubkey: new Uint8Array(p2tr.pubkey),
  };
}

/**
 * Derive the canonical BIP-86 Taproot account for `network`
 * (`m/86'/0'/0'/0/0` mainnet, `m/86'/1'/0'/0/0` testnet4).
 */
export function deriveLocalTaprootAccount(
  mnemonic: string,
  network: NetworkId,
): LocalAccountKey {
  return accountKeyFor(rootFromMnemonic(mnemonic), network);
}

/** {@link deriveLocalTaprootAccount} for every network, stretching the phrase once. */
export function deriveLocalTaprootAccounts(mnemonic: string): Record<NetworkId, LocalAccountKey> {
  const root = rootFromMnemonic(mnemonic);
  return { mainnet: accountKeyFor(root, "mainnet"), testnet4: accountKeyFor(root, "testnet4") };
}

function accountKeyFor(root: HDKey, network: NetworkId): LocalAccountKey {
  const { publicKey, btcAddress } = deriveTaprootChild(root, network);
  const publicKeyHex = bytesToHex(publicKey);
  return { btcAddress, publicKeyHex, archAddress: deriveArchAccountAddress(publicKeyHex) };
}
