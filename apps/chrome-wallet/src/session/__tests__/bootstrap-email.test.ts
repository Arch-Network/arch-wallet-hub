/**
 * Email unlock signs OTP_LOGIN_V2. The signed message covers the
 * verification-token id and the session public key, and the plaintext
 * code is not part of it. Nothing here decrypts a credential bundle
 * or stamps STAMP_LOGIN.
 */
import { describe, expect, it } from "vitest";
import { generateP256KeyPair } from "@turnkey/crypto";
import { clientSignatureMessageForLogin, signOtpLoginWithApiKey } from "../bootstrap-email";

const CODE = "000000";

function verificationToken(publicKey: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      id: "token-1",
      contact: "ada@example.com",
      public_key: publicKey,
      exp: String(Date.now() + 60_000),
    }),
  ).toString("base64url");
  return `eyJhbGciOiJFUzI1NiJ9.${payload}.sig`;
}

describe("email OTP login signature", () => {
  it("covers the token id and session public key and not the email code", async () => {
    const key = generateP256KeyPair();
    const token = verificationToken(key.publicKey);
    const built = clientSignatureMessageForLogin(token, key.publicKey);
    expect(built.message).toContain("token-1");
    expect(built.message).toContain(key.publicKey);
    expect(built.message).not.toContain(CODE);
    expect(JSON.parse(built.message)).toEqual({
      login: { publicKey: key.publicKey },
      tokenId: "token-1",
      type: "USAGE_TYPE_LOGIN",
    });

    const signature = await signOtpLoginWithApiKey({
      privateKeyHex: key.privateKey,
      publicKeyHex: key.publicKey,
      verificationToken: token,
    });
    expect(signature.scheme).toBe("CLIENT_SIGNATURE_SCHEME_API_P256");
    expect(signature.publicKey).toBe(key.publicKey);
    expect(signature.message).toBe(built.message);
    expect(signature.signature).toMatch(/^[0-9a-f]+$/);
    expect(signature.signature).not.toContain(CODE);
  });

  it("rejects a verification token that is not bound to the session key", () => {
    const key = generateP256KeyPair();
    const other = "02" + "11".repeat(32);
    expect(() => clientSignatureMessageForLogin(verificationToken(other), key.publicKey)).not.toThrow();
    return expect(
      signOtpLoginWithApiKey({
        privateKeyHex: key.privateKey,
        publicKeyHex: key.publicKey,
        verificationToken: verificationToken(other),
      }),
    ).rejects.toThrow(/different key/);
  });
});
