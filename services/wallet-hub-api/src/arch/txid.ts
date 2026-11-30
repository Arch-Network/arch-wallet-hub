import { createHash } from "node:crypto";
import { TransactionUtil, type RuntimeTransaction } from "@arch-network/arch-sdk";
import bs58 from "bs58";

/**
 * The txid an Arch node assigns to a signed runtime transaction:
 * `sha256(hex(sha256(serialize(tx))))`, as lowercase hex. It covers the
 * signatures as well as the message, so it is only known once the
 * transaction is signed — but it is known BEFORE broadcasting, which lets
 * the Hub record it before handing the transaction to the node.
 */
export function computeArchTxidHex(tx: RuntimeTransaction): string {
  const first = createHash("sha256").update(TransactionUtil.serialize(tx)).digest("hex");
  return createHash("sha256").update(first, "utf8").digest("hex");
}

/** Base58 form of a 32-byte txid (what wallets and the explorer show), or null. */
export function archTxidHexToBase58(txidHex: string): string | null {
  if (!/^[0-9a-fA-F]{64}$/.test(txidHex)) return null;
  return bs58.encode(Buffer.from(txidHex, "hex"));
}

/** The txid fields stored in `result_json` and returned to clients. */
export function archTxidFields(txidHex: string) {
  const txidBase58 = archTxidHexToBase58(txidHex);
  return { txid: txidBase58 ?? txidHex, txidHex, txidBase58 };
}
