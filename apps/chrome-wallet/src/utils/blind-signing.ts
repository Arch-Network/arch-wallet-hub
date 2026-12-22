import { interpretMessage } from "./sign-message";

/**
 * Whether the user would sign something the wallet can't decode. That
 * includes a message that is exactly a 32-byte hash in hex: an Arch
 * transaction is authorized by a BIP-322 signature over that same text, so
 * a site can pass off a transaction as a message.
 */
export function isBlindSignRequest(request: { type: string; origin: string; payload?: any }): boolean {
  if (request.type === "SIGN_ARCH_MESSAGE_HASH") return true;
  if (request.type !== "SIGN_MESSAGE") return false;
  const message = interpretMessage(request.payload?.message ?? "", request.origin);
  return message.kind === "binary" || ("text" in message && /^[0-9a-f]{64}$/i.test(message.text.trim()));
}
