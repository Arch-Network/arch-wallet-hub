import bs58 from "bs58";

/**
 * Derive the Arch account address (base58) from a compressed (33-byte hex) or
 * x-only (32-byte hex) public key. The Arch node treats account_keys as BIP-86
 * internal keys, so the identity MUST be the untweaked x-only key.
 */
export function deriveArchAccountAddress(publicKeyHex: string): string {
  const xOnlyHex = publicKeyHex.length === 66
    ? publicKeyHex.slice(2)
    : publicKeyHex;
  const buf = new Uint8Array(xOnlyHex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
  return bs58.encode(buf);
}
