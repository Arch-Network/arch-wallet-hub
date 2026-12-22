/**
 * Local BIP-39 seed phrase generation, validation, BIP-86 Taproot key
 * derivation, and local BIP-340 Schnorr signing for Arch and Bitcoin.
 *
 * Used for `kind === "local"` accounts (`authMethod === "seed"`). The
 * mnemonic is stored only inside the AES-GCM-encrypted `StoredState` blob
 * managed by `keystore` — never sent to Turnkey or the Hub.
 */
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { HDKey } from "@scure/bip32";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import type { LocalAccountKey, NetworkId } from "../state/types";
import { bitcoinTaprootAccount } from "./turnkey-material";
import { deriveArchAccountAddress } from "../utils/sdk";
import {
  bytesToHex,
  computeBip322ToSignTaprootSighash,
  hexToBytes,
} from "../utils/bip322";
import { signPsbtViaRawSighash } from "../utils/psbt-raw-sign";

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

function rootFromMnemonic(mnemonic: string): HDKey {
  const normalized = normalizeMnemonicPhrase(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid BIP-39 recovery phrase");
  }
  return HDKey.fromMasterSeed(mnemonicToSeedSync(normalized));
}

function deriveTaprootChild(root: HDKey, network: NetworkId): {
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

const SIGNING_PATHS: readonly NetworkId[] = ["mainnet", "testnet4"];

/**
 * The BIP-341 tweaked private key behind the P2TR output key `outputKey`.
 *
 * Chosen by what is being signed for, never by the selected network:
 * builds up to 0.10.3 showed the testnet path's key as a `bc1p...`
 * address, so mainnet outputs may be locked to either path.
 */
function tweakedPrivateKeyFor(root: HDKey, outputKey: Uint8Array): Uint8Array {
  const wanted = bytesToHex(outputKey);
  for (const network of SIGNING_PATHS) {
    const child = deriveTaprootChild(root, network);
    if (bytesToHex(child.outputPubkey) === wanted) return tweakPrivateKey(child);
  }
  throw new Error("This wallet's recovery phrase doesn't control the address being signed for.");
}

function tweakPrivateKey(child: {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  internalPubkey: Uint8Array;
}): Uint8Array {
  const { privateKey, publicKey, internalPubkey } = child;
  const evenPrivKey =
    publicKey[0] === 0x03 ? ecc.privateNegate(privateKey) : privateKey;
  const tweak = bitcoin.crypto.taggedHash("TapTweak", Buffer.from(internalPubkey));
  const tweaked = ecc.privateAdd(evenPrivKey, tweak);
  if (!tweaked) {
    throw new Error("Failed to tweak Taproot private key");
  }
  return tweaked;
}

/** x-only output key of a `bc1p...` / `tb1p...` address. */
function outputKeyOf(taprootAddress: string): Uint8Array {
  return bitcoin.address.fromBech32(taprootAddress).data;
}

/**
 * BIP-340 Schnorr-sign a raw 32-byte digest (hex) with the tweaked
 * Taproot key of `signerAddress`. Returns a 64-byte (r||s) lowercase hex
 * signature.
 */
export function signLocalArchPayload(
  mnemonic: string,
  signerAddress: string,
  payloadHex: string,
): string {
  const digest = hexToBytes(payloadHex);
  if (digest.length !== 32) {
    throw new Error(
      `signLocalArchPayload: expected 32-byte digest, got ${digest.length} bytes`,
    );
  }
  const key = tweakedPrivateKeyFor(rootFromMnemonic(mnemonic), outputKeyOf(signerAddress));
  const sig = ecc.signSchnorr(digest, key);
  return bytesToHex(sig);
}

/**
 * Compute the BIP-322 Taproot sighash over `messageHashHex` (as UTF-8
 * hex string, matching Arch validators and `SessionStampedSigner`) and
 * Schnorr-sign it with the Taproot key of `signerAddress`.
 */
export function signLocalArchMessageHash(
  mnemonic: string,
  signerAddress: string,
  messageHashHex: string,
): string {
  const sighash = computeBip322ToSignTaprootSighash({
    signerAddress,
    message: messageHashHex,
  });
  return signLocalArchPayload(mnemonic, signerAddress, bytesToHex(sighash));
}

/**
 * Sign a P2TR PSBT locally by computing each input's BIP-341 key-path
 * sighash and populating `tapKeySig` with a 64-byte Schnorr signature.
 * Each input is signed with the key its prevout is locked to.
 */
export async function signLocalPsbt(
  mnemonic: string,
  psbtHex: string,
  inputsToSign?: readonly number[],
): Promise<string> {
  const root = rootFromMnemonic(mnemonic);
  const parsed = bitcoin.Psbt.fromHex(psbtHex);
  await signPsbtViaRawSighash(
    parsed,
    async (digestHex, prevoutScript) => {
      const key = tweakedPrivateKeyFor(root, prevoutScript.subarray(2));
      return bytesToHex(ecc.signSchnorr(hexToBytes(digestHex), key));
    },
    inputsToSign,
  );
  return parsed.toHex();
}
