/**
 * Local BIP-39 seed phrase generation, validation, BIP-86 Taproot key
 * derivation, and local BIP-340 Schnorr signing for Arch and Bitcoin.
 *
 * Used for `kind === "local"` accounts (`authMethod === "seed"`). The
 * mnemonic is stored only inside the AES-GCM-encrypted `AppState` blob
 * managed by `keystore` — never sent to Turnkey or the Hub.
 */
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { HDKey } from "@scure/bip32";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import type { NetworkId } from "../state/types";
import { bitcoinTaprootAccount } from "./turnkey-material";
import { deriveArchAccountAddress } from "../utils/sdk";
import {
  bytesToHex,
  computeBip322ToSignTaprootSighash,
  hexToBytes,
} from "../utils/bip322";
import { signPsbtViaRawSighash } from "../utils/psbt-raw-sign";

bitcoin.initEccLib(ecc);

export interface LocalTaprootAccount {
  btcAddress: string;
  publicKeyHex: string;
  archAddress: string;
}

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

function deriveTaprootChild(mnemonic: string, network: NetworkId): {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  internalPubkey: Uint8Array;
  btcAddress: string;
  outputPubkey: Uint8Array;
} {
  const normalized = normalizeMnemonicPhrase(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid BIP-39 recovery phrase");
  }
  const seed = mnemonicToSeedSync(normalized);
  const root = HDKey.fromMasterSeed(seed);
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
): LocalTaprootAccount {
  const { publicKey, btcAddress } = deriveTaprootChild(mnemonic, network);
  const publicKeyHex = bytesToHex(publicKey);
  const archAddress = deriveArchAccountAddress(publicKeyHex);
  return { btcAddress, publicKeyHex, archAddress };
}

/**
 * Compute the BIP-341 key-path tweaked private key for signing digests
 * verifiable against the P2TR output key (`bc1p...` / `tb1p...`).
 */
function deriveTweakedTaprootPrivateKey(
  mnemonic: string,
  network: NetworkId,
): { tweakedPrivateKey: Uint8Array; btcAddress: string } {
  const { privateKey, publicKey, internalPubkey, btcAddress } =
    deriveTaprootChild(mnemonic, network);
  const evenPrivKey =
    publicKey[0] === 0x03 ? ecc.privateNegate(privateKey) : privateKey;
  const tweak = bitcoin.crypto.taggedHash("TapTweak", Buffer.from(internalPubkey));
  const tweaked = ecc.privateAdd(evenPrivKey, tweak);
  if (!tweaked) {
    throw new Error("Failed to tweak Taproot private key");
  }
  return { tweakedPrivateKey: tweaked, btcAddress };
}

/**
 * BIP-340 Schnorr-sign a raw 32-byte digest (hex) with the tweaked
 * Taproot key. Returns a 64-byte (r||s) lowercase hex signature.
 */
export function signLocalArchPayload(
  mnemonic: string,
  network: NetworkId,
  payloadHex: string,
): string {
  const digest = hexToBytes(payloadHex);
  if (digest.length !== 32) {
    throw new Error(
      `signLocalArchPayload: expected 32-byte digest, got ${digest.length} bytes`,
    );
  }
  const { tweakedPrivateKey } = deriveTweakedTaprootPrivateKey(mnemonic, network);
  const sig = ecc.signSchnorr(digest, tweakedPrivateKey);
  return bytesToHex(sig);
}

/**
 * Compute the BIP-322 Taproot sighash over `messageHashHex` (as UTF-8
 * hex string, matching Arch validators and `SessionStampedSigner`) and
 * Schnorr-sign it with the local Taproot key.
 */
export function signLocalArchMessageHash(
  mnemonic: string,
  network: NetworkId,
  messageHashHex: string,
): string {
  const { tweakedPrivateKey, btcAddress } = deriveTweakedTaprootPrivateKey(
    mnemonic,
    network,
  );
  const sighash = computeBip322ToSignTaprootSighash({
    signerAddress: btcAddress,
    message: messageHashHex,
  });
  const sig = ecc.signSchnorr(sighash, tweakedPrivateKey);
  return bytesToHex(sig);
}

/**
 * Sign a P2TR PSBT locally by computing each input's BIP-341 key-path
 * sighash and populating `tapKeySig` with a 64-byte Schnorr signature.
 */
export async function signLocalPsbt(
  mnemonic: string,
  network: NetworkId,
  psbtHex: string,
  inputsToSign?: readonly number[],
): Promise<string> {
  const { tweakedPrivateKey } = deriveTweakedTaprootPrivateKey(mnemonic, network);
  const parsed = bitcoin.Psbt.fromHex(psbtHex);
  await signPsbtViaRawSighash(
    parsed,
    async (digestHex) => {
      const sig = ecc.signSchnorr(hexToBytes(digestHex), tweakedPrivateKey);
      return bytesToHex(sig);
    },
    inputsToSign,
  );
  return parsed.toHex();
}
