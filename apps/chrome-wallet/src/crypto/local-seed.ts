/**
 * Local BIP-340 Schnorr signing for Arch and Bitcoin with a seed-phrase
 * wallet. Phrase handling and key derivation are in local-derivation.ts.
 *
 * Used for `kind === "local"` accounts (`authMethod === "seed"`). The
 * mnemonic is stored only inside the AES-GCM-encrypted `AppState` blob
 * managed by `keystore` — never sent to Turnkey or the Hub.
 */
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import type { HDKey } from "@scure/bip32";
import type { NetworkId } from "../state/types";
import { computeBip322ToSignTaprootSighash } from "../utils/bip322";
import { bytesToHex, hexToBytes } from "../utils/hex";
import { signPsbtViaRawSighash } from "../utils/psbt-raw-sign";
import { deriveTaprootChild, rootFromMnemonic } from "./local-derivation";

export {
  deriveLocalTaprootAccount,
  deriveLocalTaprootAccounts,
  generateMnemonic12,
  normalizeMnemonicPhrase,
  validateMnemonicPhrase,
} from "./local-derivation";

bitcoin.initEccLib(ecc);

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
