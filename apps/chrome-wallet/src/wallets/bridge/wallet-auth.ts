/**
 * MAIN-world bridge handlers for Ethereum (EIP-1193 / EIP-6963) and Solana
 * (Phantom / Solflare) wallet authentication.
 *
 * Kept free of heavy crypto dependencies so `injected.js` stays small;
 * secp256k1 public-key recovery happens in the extension UI (`wallet-auth.ts`).
 */
import { BridgeError } from "./errors";
import { waitForProvider } from "./detect";
import type {
  BridgeWalletAuthConnectResult,
  BridgeWalletAuthSignResult,
} from "./protocol";

interface Eip1193Provider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

interface Eip6963AnnounceEvent extends Event {
  detail?: {
    info?: { name?: string; rdns?: string };
    provider?: Eip1193Provider;
  };
}

interface SolanaWalletProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBase58(): string; toBytes(): Uint8Array };
  connect(): Promise<{ publicKey?: { toBase58(): string; toBytes(): Uint8Array } } | void>;
  signMessage(
    message: Uint8Array,
    display?: "utf8" | "hex",
  ): Promise<{ signature: Uint8Array } | Uint8Array>;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function utf8ToHex(message: string): string {
  return `0x${bytesToHex(new TextEncoder().encode(message))}`;
}

function readWindowEthereum(): { provider: Eip1193Provider; name: string } | null {
  const win = globalThis as unknown as { ethereum?: Eip1193Provider };
  const eth = win.ethereum;
  if (!eth || typeof eth.request !== "function") return null;
  const name = eth.isRabby ? "Rabby" : eth.isMetaMask ? "MetaMask" : "Ethereum Wallet";
  return { provider: eth, name };
}

function readWindowSolana(): { provider: SolanaWalletProvider; name: string } | null {
  const win = globalThis as unknown as {
    phantom?: { solana?: SolanaWalletProvider };
    solflare?: SolanaWalletProvider;
    solana?: SolanaWalletProvider;
  };
  if (win.phantom?.solana && typeof win.phantom.solana.connect === "function") {
    return { provider: win.phantom.solana, name: "Phantom" };
  }
  if (win.solflare && typeof win.solflare.connect === "function") {
    return { provider: win.solflare, name: "Solflare" };
  }
  if (win.solana && typeof win.solana.connect === "function") {
    const name = win.solana.isPhantom
      ? "Phantom"
      : win.solana.isSolflare
        ? "Solflare"
        : "Solana Wallet";
    return { provider: win.solana, name };
  }
  return null;
}

async function waitForEthereumProvider(): Promise<{ provider: Eip1193Provider; name: string }> {
  const immediate = readWindowEthereum();
  if (immediate) return immediate;

  let announced: { provider: Eip1193Provider; name: string } | null = null;
  const onAnnounce = (event: Event) => {
    const detail = (event as Eip6963AnnounceEvent).detail;
    if (detail?.provider && typeof detail.provider.request === "function") {
      if (!announced) {
        announced = {
          provider: detail.provider,
          name: detail.info?.name || "Ethereum Wallet",
        };
      }
    }
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    try {
      window.dispatchEvent(new Event("eip6963:requestProvider"));
    } catch {
      /* ignore */
    }
  }

  try {
    const found = await waitForProvider(() => announced ?? readWindowEthereum());
    if (!found) {
      throw new BridgeError(
        "PROVIDER_MISSING",
        "No Ethereum wallet detected. Install MetaMask or Rabby and refresh.",
      );
    }
    return found;
  } finally {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
    }
  }
}

async function waitForSolanaProvider(): Promise<{ provider: SolanaWalletProvider; name: string }> {
  const found = await waitForProvider(readWindowSolana);
  if (!found) {
    throw new BridgeError(
      "PROVIDER_MISSING",
      "No Solana wallet detected. Install Phantom or Solflare and refresh.",
    );
  }
  return found;
}

export async function walletAuthConnect(
  chain: "ethereum" | "solana",
  message?: string,
): Promise<BridgeWalletAuthConnectResult> {
  if (chain === "ethereum") {
    const { provider, name } = await waitForEthereumProvider();
    const accounts = (await provider.request({
      method: "eth_requestAccounts",
    })) as string[] | undefined;
    const address = Array.isArray(accounts) ? accounts[0] : undefined;
    if (!address || typeof address !== "string") {
      throw new BridgeError("PROVIDER_ERROR", "Ethereum wallet did not return an account address.");
    }
    if (!message) {
      throw new BridgeError("PROVIDER_ERROR", "Missing Ethereum connect message.");
    }
    const signature = (await provider.request({
      method: "personal_sign",
      params: [utf8ToHex(message), address],
    })) as string;
    if (!signature || typeof signature !== "string") {
      throw new BridgeError("PROVIDER_ERROR", "Ethereum wallet did not return a signature.");
    }
    return {
      chain: "ethereum",
      address,
      signatureHex: signature,
      providerName: name,
    };
  }

  const { provider, name } = await waitForSolanaProvider();
  const res = await provider.connect();
  const pk = (res && "publicKey" in res ? res.publicKey : undefined) ?? provider.publicKey;
  if (!pk || typeof pk.toBytes !== "function" || typeof pk.toBase58 !== "function") {
    throw new BridgeError("PROVIDER_ERROR", "Solana wallet did not return a public key.");
  }
  return {
    chain: "solana",
    address: pk.toBase58(),
    publicKeyHex: bytesToHex(pk.toBytes()),
    providerName: name,
  };
}

export async function walletAuthSign(
  chain: "ethereum" | "solana",
  address: string,
  payload: string,
): Promise<BridgeWalletAuthSignResult> {
  if (chain === "ethereum") {
    const { provider } = await waitForEthereumProvider();
    const sig = (await provider.request({
      method: "personal_sign",
      params: [utf8ToHex(payload), address],
    })) as string;
    if (!sig || typeof sig !== "string") {
      throw new BridgeError("PROVIDER_ERROR", "Ethereum wallet did not return a signature.");
    }
    return { signatureHex: sig.replace(/^0x/i, "") };
  }

  const { provider } = await waitForSolanaProvider();
  if (!provider.publicKey) {
    await provider.connect();
  }
  const msgBytes = new TextEncoder().encode(payload);
  const signed = await provider.signMessage(msgBytes, "utf8");
  const sigBytes = signed instanceof Uint8Array ? signed : signed.signature;
  if (!(sigBytes instanceof Uint8Array)) {
    throw new BridgeError("PROVIDER_ERROR", "Solana wallet did not return a signature.");
  }
  return { signatureHex: bytesToHex(sigBytes) };
}
