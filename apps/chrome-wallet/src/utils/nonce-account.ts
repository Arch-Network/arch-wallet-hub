/**
 * Durable nonces, as arch-network's `program/src/nonce.rs` defines them. A
 * transaction whose first step advances a nonce account carries the value
 * stored there where a recent block would be, and stays valid until the
 * nonce moves on. Arch Prime runs almost everything a wallet signs this way.
 */
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";
import type { ArchMessage } from "../prime/arch-message";

/** `SystemInstruction::AdvanceNonceAccount`, a u32 tag with no fields. */
export const ADVANCE_NONCE = 9;
/** Seed of the nonce account Arch Prime opens for each wallet (`packages/sdk/src/chain/nonce.ts` in arch-prime). */
export const NONCE_SEED = "arch-prime-nonce";
export const NONCE_SPACE = 68n;
/** `minimum_rent(68)`. */
export const NONCE_RENT_LAMPORTS = 392n;

const INITIALIZED = 1;
const AUTHORITY_AT = 4;
const NONCE_AT = 36;

/** `create_with_seed(owner, seed, system program)`: opening it takes the owner's signature. */
export function ownNonceAccount(owner: string): string {
  return bs58.encode(
    bitcoin.crypto.sha256(Uint8Array.from([...bs58.decode(owner), ...new TextEncoder().encode(NONCE_SEED), ...new Uint8Array(32)])),
  );
}

/** `durable_nonce_account_index`: the nonce account a transaction runs under, null when it names a recent block. */
export function durableNonceAccount({ header, account_keys: keys, instructions }: ArchMessage): string | null {
  const first = instructions[0];
  if (!first || !keys[first.program_id_index]?.every((byte) => byte === 0)) return null;
  if (![ADVANCE_NONCE, 0, 0, 0].every((byte, i) => first.data[i] === byte)) return null;
  const at = first.accounts[0];
  const key = at === undefined ? undefined : keys[at];
  if (at === undefined || !key) return null;
  const { num_required_signatures: signers, num_readonly_signed_accounts: fixedSigners, num_readonly_unsigned_accounts: fixed } = header;
  const writable = at < signers - fixedSigners || (at >= signers && at < keys.length - fixed);
  return writable ? bs58.encode(Uint8Array.from(key)) : null;
}

/** The value stored in a nonce account, or null when these bytes aren't one. */
export function storedNonce({ owner, data }: { owner: ArrayLike<number>; data: ArrayLike<number> }): { authority: Uint8Array; nonce: Uint8Array } | null {
  const bytes = Uint8Array.from(data);
  if (owner.length !== 32 || Array.from(owner).some((byte) => byte !== 0) || bytes.length !== Number(NONCE_SPACE)) return null;
  if (bytes[0] !== INITIALIZED || bytes[1] || bytes[2] || bytes[3]) return null;
  return { authority: bytes.subarray(AUTHORITY_AT, NONCE_AT), nonce: bytes.subarray(NONCE_AT) };
}
