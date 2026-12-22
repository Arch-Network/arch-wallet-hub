/**
 * The parts of `@arch-network/arch-sdk` and `utils/bip322.ts` that the
 * service worker needs to sign an Arch message, without their dependencies:
 * background.js has a size budget. Tests compare each one with the original.
 */
import * as bitcoin from "bitcoinjs-lib";
import { bytesToHex, hexToBytes } from "../utils/hex";

const { sha256 } = bitcoin.crypto;
const utf8 = new TextEncoder();

export interface ArchMessage {
  header: {
    num_required_signatures: number;
    num_readonly_signed_accounts: number;
    num_readonly_unsigned_accounts: number;
  };
  account_keys: number[][];
  recent_blockhash: number[];
  instructions: Array<{ program_id_index: number; accounts: number[]; data: number[] }>;
}

export function littleEndian(value: bigint | number, size: number): number[] {
  const n = BigInt(value);
  return Array.from({ length: size }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
}

/** `SanitizedMessageUtil.hash` as the 64-character hex string that gets signed. */
export function archMessageHashHex({ header, account_keys, recent_blockhash, instructions }: ArchMessage): string {
  const bytes = Uint8Array.from([
    header.num_required_signatures,
    header.num_readonly_signed_accounts,
    header.num_readonly_unsigned_accounts,
    ...littleEndian(account_keys.length, 4),
    ...account_keys.flat(),
    ...recent_blockhash,
    ...littleEndian(instructions.length, 4),
    ...instructions.flatMap(({ program_id_index, accounts, data }) => [
      program_id_index,
      ...littleEndian(accounts.length, 4),
      ...accounts,
      ...littleEndian(data.length, 4),
      ...data,
    ]),
  ]);
  return bytesToHex(sha256(utf8.encode(bytesToHex(sha256(bytes)))));
}

/** BIP-341 key-path digest of the BIP-322 `to_sign` transaction for a Taproot address. */
export function bip322TaprootDigest(address: string, message: string, sighashType = 0): Uint8Array {
  const script = bitcoin.address.toOutputScript(address, networkOf(address));
  const tag = sha256(utf8.encode("BIP0322-signed-message"));
  const messageHash = sha256(Uint8Array.from([...tag, ...tag, ...utf8.encode(message)]));
  const toSpend = new bitcoin.Transaction();
  toSpend.version = 0;
  toSpend.addInput(new Uint8Array(32), 0xffffffff, 0, Uint8Array.from([0, 32, ...messageHash]));
  toSpend.addOutput(script, 0n);
  const toSign = new bitcoin.Transaction();
  toSign.version = 0;
  toSign.addInput(toSpend.getHash(), 0, 0);
  toSign.addOutput(Uint8Array.of(0x6a), 0n);
  return toSign.hashForWitnessV1(0, [script], [0n], sighashType);
}

function networkOf(address: string): bitcoin.Network {
  return address.startsWith("bc1") ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
}

/** The 64-byte signature in what a linked wallet's `signMessage` returns. */
export function schnorrFromWallet(raw: string): Uint8Array {
  const bytes = /^[0-9a-f]+$/i.test(raw) ? hexToBytes(raw) : Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  // A BIP-322 "simple" witness is an item count, a length and the signature.
  const signature = bytes[0] === 1 && bytes[1] === bytes.length - 2 ? bytes.subarray(2) : bytes;
  // A 65th byte is the sighash type, which Arch doesn't take.
  return signature.slice(0, 64);
}

/**
 * `PubkeyUtil.findProgramAddress`. Arch takes the first candidate (bump 255):
 * its off-curve check is against 33-byte secp256k1 points, which no 32-byte
 * hash is. The bridge's live mainnet accounts all have that bump.
 */
export function programAddress(seeds: ArrayLike<number>[], programId: Uint8Array): Uint8Array {
  return sha256(Uint8Array.from([...seeds.flatMap((seed) => Array.from(seed)), 255, ...programId]));
}
