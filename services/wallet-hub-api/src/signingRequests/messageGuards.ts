/**
 * Guards for `arch.sign_message` payloads.
 *
 * An Arch transaction signature is a BIP-322 signature, by the account's
 * Taproot key, over `SanitizedMessageUtil.hash(message)`: the 64-char
 * lowercase hex of the transaction digest, as ASCII bytes. `arch.sign_message`
 * BIP-322-signs arbitrary dapp bytes for the same address with no domain
 * separation, so a "message" that is those 64 hex chars yields a signature
 * that is valid for the transaction. Such messages are refused outright;
 * transaction hashes must go through the dedicated hash-signing flow, which
 * shows the user a blind-signing warning.
 *
 * We refuse rather than prefix a domain tag, because a prefix would change
 * every signature dapps already verify.
 */

const HEX64 = /^[0-9a-fA-F]{64}$/;
const HEX64_0X = /^0[xX][0-9a-fA-F]{64}$/;

/**
 * True when `bytes` could stand in for a transaction hash: exactly 32 raw
 * bytes, or 64 ASCII hex characters (any case, optional `0x` prefix).
 */
export function isTransactionHashLikeMessage(bytes: Uint8Array): boolean {
  if (bytes.length === 32) return true;
  if (bytes.length !== 64 && bytes.length !== 66) return false;
  let ascii = "";
  for (const b of bytes) {
    if (b > 0x7f) return false;
    ascii += String.fromCharCode(b);
  }
  return bytes.length === 64 ? HEX64.test(ascii) : HEX64_0X.test(ascii);
}

export const TRANSACTION_HASH_MESSAGE_ERROR =
  "arch.sign_message refuses messages that look like a transaction hash " +
  "(32 bytes, or 64 hex characters with an optional 0x prefix). " +
  "Use the transaction-hash signing flow (signArchMessageHash) to sign Arch transactions.";

/**
 * Decode `bytes` as UTF-8 for display, or null when they are not valid UTF-8
 * or contain a C0 control character other than tab, LF or CR. NUL in
 * particular can't be stored in Postgres jsonb.
 */
export function decodeDisplayableUtf8(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) ? null : text;
}
