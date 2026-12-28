/**
 * BIP-39 phrase handling and BIP-86 Taproot key derivation. Kept apart
 * from signing (local-seed.ts), which only the service worker does.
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
import { normalizeMnemonicPhrase } from "./mnemonic-parse";

export {
  analyzeMnemonicInput,
  normalizeMnemonicPhrase,
  parseMnemonicWords,
  suggestMnemonicWords,
  validateMnemonicPhrase,
} from "./mnemonic-parse";

bitcoin.initEccLib(ecc);

/** Generate a fresh 12-word (128-bit entropy) BIP-39 English mnemonic. */
export function generateMnemonic12(): string {
  return generateMnemonic(wordlist, 128);
}

/**
 * Takes every BIP-39 length, not only the 12 and 24 words import now asks
 * for: earlier builds imported 15, 18 and 21 too, and those wallets sign here.
 */
export function rootFromMnemonic(mnemonic: string, passphrase = ""): HDKey {
  const normalized = normalizeMnemonicPhrase(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid recovery phrase");
  }
  return HDKey.fromMasterSeed(mnemonicToSeedSync(normalized, passphrase));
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
  passphrase = "",
): LocalAccountKey {
  return accountKeyFor(rootFromMnemonic(mnemonic, passphrase), network);
}

/** {@link deriveLocalTaprootAccount} for every network, stretching the phrase once. */
export function deriveLocalTaprootAccounts(
  mnemonic: string,
  passphrase = "",
): Record<NetworkId, LocalAccountKey> {
  const root = rootFromMnemonic(mnemonic, passphrase);
  return { mainnet: accountKeyFor(root, "mainnet"), testnet4: accountKeyFor(root, "testnet4") };
}

function accountKeyFor(root: HDKey, network: NetworkId): LocalAccountKey {
  const { publicKey, btcAddress } = deriveTaprootChild(root, network);
  const publicKeyHex = bytesToHex(publicKey);
  return { btcAddress, publicKeyHex, archAddress: deriveArchAccountAddress(publicKeyHex) };
}
