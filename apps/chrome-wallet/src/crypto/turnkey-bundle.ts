/**
 * P-256 key the encrypted email OTP flow encrypts its code to.
 *
 * WebCrypto (not `@turnkey/crypto.generateP256KeyPair`) so the work
 * stays off the extension UI thread. The compressed public half goes
 * into `encryptOtpCodeToBundle`. Passkey recovery keeps the private
 * half long enough to stamp CREATE_AUTHENTICATORS_V2; email unlock
 * uses an IndexedDB key instead.
 */

export interface EphemeralRecoveryKeypair {
  /** Hex of the 32-byte raw private key. Keep in memory only. */
  privateKeyHex: string;
  /** Hex of the 33-byte compressed public key. */
  publicKeyHex: string;
  /** Hex of the 65-byte (0x04-prefixed) uncompressed public key. This
   *  is the format Turnkey's `targetPublicKey` parameter expects. */
  publicKeyUncompressedHex: string;
}

/**
 * Generate a fresh P-256 keypair to use as the recovery target.
 *
 * Important: this uses browser WebCrypto instead of
 * `@turnkey/crypto.generateP256KeyPair()`. The Turnkey helper is
 * synchronous and can do enough elliptic-curve work on the extension
 * UI thread that OTP submit appears to freeze Chrome. WebCrypto runs
 * asynchronously in the browser crypto backend, which keeps the
 * popup/sidepanel responsive while the key is minted.
 *
 * The private half stays in this process (don't persist it); the
 * uncompressed public half is sent to the Hub.
 */
export async function generateRecoveryKeypair(): Promise<EphemeralRecoveryKeypair> {
  const keypair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keypair.privateKey);
  if (!jwk.d || !jwk.x || !jwk.y) {
    throw new Error("Failed to export recovery key material");
  }
  const d = base64UrlToBytes(jwk.d);
  const x = base64UrlToBytes(jwk.x);
  const y = base64UrlToBytes(jwk.y);
  if (d.length !== 32 || x.length !== 32 || y.length !== 32) {
    throw new Error("Unexpected P-256 recovery key shape");
  }
  const privateKeyHex = uint8ArrayToHex(d);
  const xHex = uint8ArrayToHex(x);
  const yHex = uint8ArrayToHex(y);
  const compressedPrefix = (y[y.length - 1]! & 1) === 1 ? "03" : "02";
  return {
    privateKeyHex,
    publicKeyHex: `${compressedPrefix}${xHex}`,
    publicKeyUncompressedHex: `04${xHex}${yHex}`,
  };
}

function uint8ArrayToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    Math.ceil(value.length / 4) * 4,
    "=",
  );
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
