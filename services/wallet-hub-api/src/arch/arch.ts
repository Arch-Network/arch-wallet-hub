import {
  ArchConnection,
  RpcConnection,
  type RuntimeTransaction
} from "@arch-network/arch-sdk";
import bs58 from "bs58";

export function createArchRpcClient(nodeUrl: string) {
  const provider = new RpcConnection(nodeUrl);
  return ArchConnection(provider);
}

export async function waitForProcessedTransaction(params: {
  nodeUrl: string;
  txid: string;
  timeoutMs?: number;
  pollMs?: number;
}) {
  const arch = createArchRpcClient(params.nodeUrl);
  const timeoutMs = params.timeoutMs ?? 10_000;
  const pollMs = params.pollMs ?? 500;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // The SDK's fetch has no timeout: bound each call by what is left of
    // the budget so a stalled node cannot hold the caller past it.
    const remainingMs = Math.max(1, deadline - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const processed = await Promise.race([
      arch.getProcessedTransaction(params.txid).catch(() => undefined),
      new Promise<undefined>((r) => {
        timer = setTimeout(() => r(undefined), remainingMs);
      })
    ]).finally(() => clearTimeout(timer));
    if (processed) return processed;
    await new Promise((r) => setTimeout(r, pollMs));
  }

  return undefined;
}

/**
 * Get the best finalized blockhash from Arch RPC.
 * Falls back to best blockhash if finalized is not available.
 */
export async function getFinalizedBlockhash(nodeUrl: string): Promise<string> {
  const arch = createArchRpcClient(nodeUrl);
  try {
    // Try to call getBestFinalizedBlockHash if it exists
    if (typeof (arch as any).getBestFinalizedBlockHash === "function") {
      return await (arch as any).getBestFinalizedBlockHash();
    }
    // Method doesn't exist, fall back to best blockhash
    return await arch.getBestBlockHash();
  } catch (err: any) {
    // If finalized fails, fall back to best blockhash
    return await arch.getBestBlockHash();
  }
}

export async function submitArchTransaction(params: {
  nodeUrl: string;
  tx: RuntimeTransaction;
}) {
  const arch = createArchRpcClient(params.nodeUrl);
  return await arch.sendTransaction(params.tx);
}

/**
 * A caller-supplied address that is not base58, or not 32 bytes. `statusCode`
 * makes Fastify answer 400 instead of letting the decoder's message become a
 * 500.
 */
export class InvalidPubkeyError extends Error {
  statusCode = 400;
  constructor(message = "Invalid base58 address") {
    super(message);
    this.name = "InvalidPubkeyError";
  }
}

/** An Arch pubkey is 32 bytes. */
export const ARCH_PUBKEY_BYTES = 32;

/**
 * Parse an Arch account address (base58) into the 32-byte pubkey type expected by arch-sdk.
 * A string that is not base58, or does not decode to 32 bytes, is a client error:
 * arch-sdk serializes a key of any length without complaint, so a short or long
 * one would otherwise become a malformed message the user is asked to sign.
 */
export function parsePubkey(pubkeyBase58: string): Uint8Array {
  let decoded: Uint8Array;
  try {
    decoded = new Uint8Array(bs58.decode(pubkeyBase58));
  } catch {
    throw new InvalidPubkeyError();
  }
  if (decoded.length !== ARCH_PUBKEY_BYTES) {
    throw new InvalidPubkeyError(`Invalid Arch address: must decode to ${ARCH_PUBKEY_BYTES} bytes`);
  }
  return decoded;
}
