/**
 * Whether an Arch transaction belongs to the selected network. A transaction
 * names a recent block, and only the network that has that block runs it.
 * The same account exists on every network, so a site could ask a wallet on
 * Testnet to sign what is really a Mainnet transaction.
 */
import { MAINNET_CONFIG, TESTNET_CONFIG } from "@arch/swap-engine";
import type { NetworkId } from "../state/types";

const TIMEOUT_MS = 8_000;
const NOT_FOUND = 404;

/** `true` / `false` when the network answered, null when it couldn't be asked. */
export async function networkHasBlock(network: NetworkId, blockHashHex: string): Promise<boolean | null> {
  const { archRpcUrl } = network === "mainnet" ? MAINNET_CONFIG : TESTNET_CONFIG;
  try {
    const reply = await fetch(archRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "get_block", params: blockHashHex }),
      credentials: "omit",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then((res) => res.json());
    if (reply?.error) return reply.error.code === NOT_FOUND ? false : null;
    return reply?.result ? true : null;
  } catch {
    return null;
  }
}
