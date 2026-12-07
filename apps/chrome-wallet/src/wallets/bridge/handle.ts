import { classifyProviderError } from "./errors";
import { phantomConnect, phantomSign } from "./phantom";
import type { BridgeRequest, BridgeResponse } from "./protocol";
import { unisatConnect, unisatSign } from "./unisat";
import { walletAuthConnect, walletAuthSign } from "./wallet-auth";
import { xverseConnect, xverseSign } from "./xverse";

const LABELS = {
  xverse: "Xverse",
  unisat: "UniSat",
  phantom: "Phantom",
  ethereum: "Ethereum wallet",
  solana: "Solana wallet",
} as const;

/** Run one bridge request in the connector page and report a typed result. */
export async function handleBridgeRequest(req: BridgeRequest): Promise<BridgeResponse> {
  const label = LABELS[req.provider] ?? "The wallet";
  try {
    let data: unknown;
    if (req.provider === "xverse") {
      data = req.method === "connect" ? await xverseConnect(req.args.network) : await xverseSign(req);
    } else if (req.provider === "unisat") {
      data =
        req.method === "connect"
          ? await unisatConnect(req.args.network, req.args.followWallet)
          : await unisatSign(req);
    } else if (req.provider === "phantom") {
      data = req.method === "connect" ? await phantomConnect(req.args.network) : await phantomSign(req);
    } else if (req.provider === "ethereum" || req.provider === "solana") {
      data =
        req.method === "walletAuthConnect"
          ? await walletAuthConnect(req.provider, req.args.message)
          : await walletAuthSign(req.provider, req.args.address, req.args.payload);
    } else {
      return { success: false, code: "UNSUPPORTED", error: `Unsupported wallet: ${String((req as any).provider)}` };
    }
    return { success: true, data };
  } catch (err) {
    const e = classifyProviderError(err, label);
    return { success: false, error: e.message, code: e.code };
  }
}
