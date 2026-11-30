import { TransactionUtil } from "@arch-network/arch-sdk";

import { toSdkMessage } from "@/lib/arch/signing";
import type { RuntimeTransaction } from "@/lib/arch/types";

const toHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The txid an Arch node assigns to a fully signed transaction:
 * `sha256(hex(sha256(serialize(tx))))` as lowercase hex. It covers the
 * signatures, so it is only final once every signature is attached — but
 * it is known before submitting, which lets callers follow the
 * transaction even if the submit reply is lost.
 */
export async function computeRuntimeTxid(tx: RuntimeTransaction): Promise<string> {
  const serialized = TransactionUtil.serialize({
    version: tx.version ?? 0,
    signatures: tx.signatures.map((s) => Uint8Array.from(s)),
    message: toSdkMessage(tx.message),
  } as Parameters<typeof TransactionUtil.serialize>[0]);
  const first = toHex(await crypto.subtle.digest("SHA-256", serialized));
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(first)));
}
