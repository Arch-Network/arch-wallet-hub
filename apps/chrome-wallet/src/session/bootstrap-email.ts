/**
 * Email session after OTP_LOGIN_V2.
 *
 * The Hub emails a code with INIT_OTP_V3 and returns
 * `otpEncryptionTargetBundle`. This module encrypts nothing itself —
 * callers pass the code through `@turnkey/crypto`'s
 * `encryptOtpCodeToBundle` — and it never decrypts a credentialBundle
 * or stamps STAMP_LOGIN.
 *
 * OTP_LOGIN_V2 registers the same P-256 key the bundle was encrypted
 * to. The client signature covers the verification-token id (only
 * known after VERIFY_OTP_V2) and that public key. The message shape
 * matches `@turnkey/core`'s `getClientSignatureMessageForLogin`, which
 * this package does not depend on.
 *
 * An email unlock keeps that key in IndexedDB (`IndexedDbStamper`) and
 * adopts it as the signing session. Passkey recovery keeps an
 * extractable copy long enough to stamp CREATE_AUTHENTICATORS_V2.
 */

import { ApiKeyStamper, SignatureFormat } from "@turnkey/api-key-stamper";
import { IndexedDbStamper } from "@turnkey/indexed-db-stamper";
import { pointEncode, uint8ArrayToHexString } from "@turnkey/encoding";

export interface OtpLoginClientSignature {
  scheme: "CLIENT_SIGNATURE_SCHEME_API_P256";
  publicKey: string;
  message: string;
  signature: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function decodeBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function verificationClaims(verificationToken: string): { id: string; publicKey: string } {
  let claims: Record<string, unknown>;
  try {
    const payload = verificationToken.split(".")[1] ?? "";
    claims = JSON.parse(decodeBase64Url(payload)) as Record<string, unknown>;
  } catch {
    throw new Error("Turnkey verification token is unreadable");
  }
  const id = claims.id;
  const publicKey = claims.public_key ?? claims.publicKey;
  if (typeof id !== "string" || !id || typeof publicKey !== "string" || !publicKey) {
    throw new Error("Turnkey verification token is missing its key binding");
  }
  return { id, publicKey };
}

/**
 * JSON Turnkey checks for OTP_LOGIN_V2. Key order is part of the
 * signed bytes: `login`, then `tokenId`, then `type`.
 */
export function clientSignatureMessageForLogin(
  verificationToken: string,
  sessionPublicKey: string,
): { message: string; verificationPublicKey: string } {
  const decoded = verificationClaims(verificationToken);
  return {
    message: JSON.stringify({
      login: { publicKey: sessionPublicKey },
      tokenId: decoded.id,
      type: "USAGE_TYPE_LOGIN",
    }),
    verificationPublicKey: decoded.publicKey,
  };
}

function toClientSignature(
  verificationToken: string,
  sessionPublicKey: string,
  signature: string,
): OtpLoginClientSignature {
  const { message, verificationPublicKey } = clientSignatureMessageForLogin(
    verificationToken,
    sessionPublicKey,
  );
  if (verificationPublicKey.toLowerCase() !== sessionPublicKey.toLowerCase()) {
    throw new Error("Verification token is bound to a different key than this session");
  }
  return {
    scheme: "CLIENT_SIGNATURE_SCHEME_API_P256",
    publicKey: verificationPublicKey,
    message,
    signature,
  };
}

/**
 * Non-extractable P-256 key that is not written to IndexedDB yet, so a
 * rejected code does not wipe the signing key already on this device.
 * WebCrypto's ECDSA signature is raw r||s, which is what OTP_LOGIN_V2 wants.
 */
export async function createEmailSessionKey(): Promise<{
  publicKeyHex: string;
  keyPair: CryptoKeyPair;
}> {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("Failed to mint email session key");
  // Same compression IndexedDbStamper stores, so the key OTP_LOGIN
  // registers is the key later stamps present.
  return { publicKeyHex: uint8ArrayToHexString(pointEncode(raw)), keyPair };
}

export async function signOtpLoginWithKeyPair(params: {
  keyPair: CryptoKeyPair;
  verificationToken: string;
  sessionPublicKey: string;
}): Promise<OtpLoginClientSignature> {
  const { message } = clientSignatureMessageForLogin(params.verificationToken, params.sessionPublicKey);
  const raw = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, params.keyPair.privateKey, new TextEncoder().encode(message)),
  );
  return toClientSignature(params.verificationToken, params.sessionPublicKey, bytesToHex(raw));
}

/** Persist a key OTP_LOGIN_V2 already registered. Overwrites the previous IndexedDB key. */
export async function installEmailSessionKey(keyPair: CryptoKeyPair): Promise<IndexedDbStamper> {
  const stamper = new IndexedDbStamper();
  await stamper.init();
  await stamper.resetKeyPair(keyPair);
  return stamper;
}

/** Extractable key used to enroll a replacement passkey after login. */
export async function signOtpLoginWithApiKey(params: {
  privateKeyHex: string;
  publicKeyHex: string;
  verificationToken: string;
}): Promise<OtpLoginClientSignature> {
  const stamper = new ApiKeyStamper({
    apiPublicKey: params.publicKeyHex,
    apiPrivateKey: params.privateKeyHex,
  });
  const signature = await stamper.sign(
    clientSignatureMessageForLogin(params.verificationToken, params.publicKeyHex).message,
    SignatureFormat.Raw,
  );
  return toClientSignature(params.verificationToken, params.publicKeyHex, signature);
}

/** Reload the key OTP_LOGIN_V2 already registered. Does not rotate it. */
export async function loadEmailSessionKey(expectedPublicKeyHex: string): Promise<IndexedDbStamper> {
  const stamper = new IndexedDbStamper();
  await stamper.init();
  const publicKeyHex = stamper.getPublicKey();
  if (!publicKeyHex || publicKeyHex.toLowerCase() !== expectedPublicKeyHex.toLowerCase()) {
    throw new Error("The email signing key for this code is gone. Request a new code.");
  }
  return stamper;
}
