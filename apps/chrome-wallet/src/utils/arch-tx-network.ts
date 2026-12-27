/**
 * Whether an Arch transaction belongs to the selected network. A transaction
 * names a recent block, or the value stored in a nonce account, and only the
 * network that has it runs it. The same account exists on every network, so
 * a site could ask a wallet on Testnet to sign what is really a Mainnet
 * transaction.
 */
import { MAINNET_CONFIG, TESTNET_CONFIG } from "@arch/swap-engine";
import bs58 from "bs58";
import type { NetworkId } from "../state/types";
import type { ArchTxPreview } from "./arch-tx-preview";
import { bytesToHex } from "./hex";
import { storedNonce } from "./nonce-account";

const TIMEOUT_MS = 8_000;
const NOT_FOUND = 404;

/** `true` / `false` when the network answered, null when it couldn't be asked. */
export async function networkRuns(
  network: NetworkId,
  { recentBlockhashHex, nonceAccount }: Pick<ArchTxPreview, "recentBlockhashHex" | "nonceAccount">,
): Promise<boolean | null> {
  const { archRpcUrl } = network === "mainnet" ? MAINNET_CONFIG : TESTNET_CONFIG;
  const [method, params] = nonceAccount
    ? ["read_account_info", Array.from(bs58.decode(nonceAccount))]
    : ["get_block", recentBlockhashHex];
  try {
    const reply = await fetch(archRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      credentials: "omit",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then((res) => res.json());
    if (reply?.error) return reply.error.code === NOT_FOUND ? false : null;
    if (!reply?.result) return null;
    if (!nonceAccount) return true;
    const stored = storedNonce(reply.result);
    return stored !== null && bytesToHex(stored.nonce) === recentBlockhashHex;
  } catch {
    return null;
  }
}
