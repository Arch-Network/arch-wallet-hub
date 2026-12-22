import { describe, expect, it } from "vitest";
import { isBlindSignRequest } from "../blind-signing";

const origin = "https://dapp.example";
const hexOf = (text: string) => Buffer.from(text, "utf8").toString("hex");
const signMessage = (message: string) => isBlindSignRequest({ type: "SIGN_MESSAGE", origin, payload: { message } });

describe("isBlindSignRequest", () => {
  it("an Arch transaction hash is always blind", () => {
    expect(isBlindSignRequest({ type: "SIGN_ARCH_MESSAGE_HASH", origin, payload: { messageHashHex: "ab".repeat(32) } })).toBe(true);
  });

  it("raw bytes are blind", () => {
    expect(signMessage("ff00fe80")).toBe(true);
  });

  it("a message whose text is a 32-byte hash is blind: it can authorize a transaction", () => {
    expect(signMessage(hexOf("ab".repeat(32)))).toBe(true);
    expect(signMessage(hexOf(`${"AB".repeat(32)}\n`))).toBe(true);
  });

  it("readable messages are not", () => {
    expect(signMessage(hexOf("Sign in to Example"))).toBe(false);
    expect(signMessage(hexOf(`Order ${"ab".repeat(32)}`))).toBe(false);
    expect(signMessage(hexOf('{"action":"login"}'))).toBe(false);
  });

  it.each(["CONNECT", "SEND_TRANSFER", "SEND_TOKEN_TRANSFER", "SIGN_PSBT"])("%s is decoded by the wallet", (type) => {
    expect(isBlindSignRequest({ type, origin, payload: {} })).toBe(false);
  });
});
