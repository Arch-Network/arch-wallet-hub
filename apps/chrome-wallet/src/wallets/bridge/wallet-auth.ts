/**
 * MAIN-world bridge handlers for Ethereum (EIP-1193 / EIP-6963) and Solana
 * (Phantom / Solflare) wallet authentication.
 *
 * Kept free of heavy crypto dependencies so `connector.js` stays small;
 * secp256k1 public-key recovery happens in the extension UI (`wallet-auth.ts`).
 */
import { BridgeError, bridgeErrors, shortAddress } from "./errors";
import { waitForProvider } from "./detect";
import type {
  BridgeWalletAuthConnectResult,
  BridgeWalletAuthSignResult,
} from "./protocol";

interface Eip1193Provider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  isPhantom?: boolean;
  isBraveWallet?: boolean;
  providers?: Eip1193Provider[];
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

interface DiscoveredEthereumProvider {
  provider: Eip1193Provider;
  name: string;
  rdns?: string;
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

function inferEthereumProviderName(provider: Eip1193Provider, announcedName?: string): string {
  if (announcedName) return announcedName;
  if (provider.isRabby) return "Rabby";
  if (provider.isPhantom) return "Phantom";
  if (provider.isMetaMask) return "MetaMask";
  return "Ethereum Wallet";
}

function rankEthereumProvider({ provider, rdns }: DiscoveredEthereumProvider): number {
  if (
    rdns === "io.metamask" ||
    rdns === "io.metamask.flask" ||
    (provider.isMetaMask && !provider.isPhantom && !provider.isRabby && !provider.isBraveWallet)
  ) {
    return 1;
  }
  if (rdns === "io.rabby" || provider.isRabby) {
    return 2;
  }
  if (rdns !== "app.phantom" && !provider.isPhantom) {
    return 3;
  }
  return 4;
}

function collectWindowEthereumProviders(): DiscoveredEthereumProvider[] {
  const win = globalThis as unknown as { ethereum?: Eip1193Provider };
  const eth = win.ethereum;
  if (!eth) return [];

  const results: DiscoveredEthereumProvider[] = [];
  const seen = new Set<Eip1193Provider>();
  const add = (p: Eip1193Provider | undefined) => {
    if (!p || typeof p.request !== "function" || seen.has(p)) return;
    seen.add(p);
    results.push({ provider: p, name: inferEthereumProviderName(p) });
  };

  if (Array.isArray(eth.providers)) {
    for (const p of eth.providers) add(p);
  }
  add(eth);
  return results;
}

function pickBestEthereumProvider(
  announced: DiscoveredEthereumProvider[],
  windowProviders: DiscoveredEthereumProvider[],
): { provider: Eip1193Provider; name: string; rank: number } | null {
  const merged: DiscoveredEthereumProvider[] = [];
  const seen = new Set<Eip1193Provider>();
  for (const item of [...announced, ...windowProviders]) {
    if (seen.has(item.provider)) continue;
    seen.add(item.provider);
    merged.push(item);
  }
  if (merged.length === 0) return null;

  let best = merged[0]!;
  let bestRank = rankEthereumProvider(best);
  for (let i = 1; i < merged.length; i++) {
    const candidate = merged[i]!;
    const rank = rankEthereumProvider(candidate);
    if (rank < bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return { provider: best.provider, name: best.name, rank: bestRank };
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

const EIP6963_DISCOVERY_TIMEOUT_MS = 1_500;
const EIP6963_POLL_INTERVAL_MS = 150;

async function waitForEthereumProvider(): Promise<{ provider: Eip1193Provider; name: string }> {
  const announced: DiscoveredEthereumProvider[] = [];
  const onAnnounce = (event: Event) => {
    const detail = (event as Eip6963AnnounceEvent).detail;
    if (detail?.provider && typeof detail.provider.request === "function") {
      announced.push({
        provider: detail.provider,
        name: inferEthereumProviderName(detail.provider, detail.info?.name),
        rdns: detail.info?.rdns,
      });
    }
  };

  const hasWindowEvents =
    typeof window !== "undefined" && typeof window.addEventListener === "function";

  const requestProviders = () => {
    if (!hasWindowEvents) return;
    try {
      window.dispatchEvent(new Event("eip6963:requestProvider"));
    } catch {
      /* ignore */
    }
  };

  if (hasWindowEvents) {
    window.addEventListener("eip6963:announceProvider", onAnnounce);
  }

  try {
    const deadline = Date.now() + EIP6963_DISCOVERY_TIMEOUT_MS;
    for (;;) {
      requestProviders();
      const best = pickBestEthereumProvider(announced, collectWindowEthereumProviders());
      // Return early as soon as a Priority 1/2 Ethereum wallet (MetaMask / Rabby)
      // announces; otherwise wait the full discovery window before falling back
      // to lower-priority providers like Phantom EVM so late-injecting extensions
      // on a fresh connector tab have time to announce.
      if (best && best.rank <= 2) {
        return { provider: best.provider, name: best.name };
      }
      if (Date.now() >= deadline) {
        if (best) {
          return { provider: best.provider, name: best.name };
        }
        throw new BridgeError(
          "PROVIDER_MISSING",
          'No Ethereum wallet detected. Make sure MetaMask or Rabby is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
        );
      }
      await new Promise<void>((resolve) => setTimeout(resolve, EIP6963_POLL_INTERVAL_MS));
    }
  } finally {
    if (hasWindowEvents && typeof window.removeEventListener === "function") {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
    }
  }
}

async function waitForSolanaProvider(): Promise<{ provider: SolanaWalletProvider; name: string }> {
  const found = await waitForProvider(readWindowSolana);
  if (!found) {
    throw new BridgeError(
      "PROVIDER_MISSING",
      'No Solana wallet detected. Make sure Phantom or Solflare is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
    );
  }
  return found;
}

function mapEthereumProviderError(err: unknown, providerName: string): BridgeError {
  if (err instanceof BridgeError) return err;
  const code = (err as { code?: unknown })?.code;
  const message = String((err as { message?: unknown })?.message ?? err ?? "").trim();
  if (code === 4001) {
    return bridgeErrors.rejected(providerName);
  }
  if (code === -32002) {
    return new BridgeError(
      "PROVIDER_ERROR",
      `${providerName} already has a pending request. Open ${providerName} to finish or dismiss it, then try again.`,
    );
  }
  return new BridgeError(
    "PROVIDER_ERROR",
    message ? `${providerName}: ${message}` : `${providerName} returned an error.`,
  );
}

async function getOrRequestEthereumAddress(
  provider: Eip1193Provider,
  providerName: string,
): Promise<string> {
  let accounts: string[] | undefined;
  try {
    accounts = (await provider.request({ method: "eth_accounts" })) as string[] | undefined;
  } catch {
    accounts = undefined;
  }
  let address = Array.isArray(accounts) ? accounts[0] : undefined;
  if (!address || typeof address !== "string") {
    try {
      accounts = (await provider.request({
        method: "eth_requestAccounts",
      })) as string[] | undefined;
    } catch (err) {
      throw mapEthereumProviderError(err, providerName);
    }
    address = Array.isArray(accounts) ? accounts[0] : undefined;
  }
  if (!address || typeof address !== "string") {
    throw new BridgeError("PROVIDER_ERROR", `${providerName} did not return an account address.`);
  }
  return address;
}

export async function walletAuthConnect(
  chain: "ethereum" | "solana",
  message?: string,
): Promise<BridgeWalletAuthConnectResult> {
  if (chain === "ethereum") {
    const { provider, name } = await waitForEthereumProvider();
    const address = await getOrRequestEthereumAddress(provider, name);
    if (!message) {
      throw new BridgeError("PROVIDER_ERROR", "Missing Ethereum connect message.");
    }
    let signature: string;
    try {
      signature = (await provider.request({
        method: "personal_sign",
        params: [utf8ToHex(message), address],
      })) as string;
    } catch (err) {
      throw mapEthereumProviderError(err, name);
    }
    if (!signature || typeof signature !== "string") {
      throw new BridgeError("PROVIDER_ERROR", `${name} did not return a signature.`);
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
  if (!message) {
    throw new BridgeError("PROVIDER_ERROR", "Missing Solana connect message.");
  }
  const signed = await provider.signMessage(new TextEncoder().encode(message), "utf8");
  const sigBytes = signed instanceof Uint8Array ? signed : signed?.signature;
  if (!(sigBytes instanceof Uint8Array)) {
    throw new BridgeError("PROVIDER_ERROR", `${name} did not return a signature.`);
  }
  return {
    chain: "solana",
    address: pk.toBase58(),
    publicKeyHex: bytesToHex(pk.toBytes()),
    signatureHex: bytesToHex(sigBytes),
    providerName: name,
  };
}

async function ensureEthereumAddressAuthorized(
  provider: Eip1193Provider,
  providerName: string,
  expectedAddress: string,
): Promise<string> {
  const target = expectedAddress.toLowerCase();
  const findMatch = (accounts: unknown): string | undefined => {
    if (!Array.isArray(accounts)) return undefined;
    return accounts.find(
      (a): a is string => typeof a === "string" && a.toLowerCase() === target,
    );
  };

  let accounts: unknown;
  try {
    accounts = await provider.request({ method: "eth_accounts" });
  } catch {
    accounts = undefined;
  }

  let matched = findMatch(accounts);
  if (!matched) {
    try {
      accounts = await provider.request({ method: "eth_requestAccounts" });
    } catch (err) {
      throw mapEthereumProviderError(err, providerName);
    }
    matched = findMatch(accounts);
  }

  if (!matched) {
    throw new BridgeError(
      "ACCOUNT_MISMATCH",
      `${providerName} is not authorized for ${shortAddress(expectedAddress)}. Switch to ${shortAddress(expectedAddress)} in ${providerName}, or switch your active account in Arch Wallet.`,
    );
  }

  return matched;
}

export async function walletAuthSign(
  chain: "ethereum" | "solana",
  address: string,
  payload: string,
): Promise<BridgeWalletAuthSignResult> {
  if (chain === "ethereum") {
    const { provider, name } = await waitForEthereumProvider();
    const authorizedAddress = await ensureEthereumAddressAuthorized(provider, name, address);
    let sig: string;
    try {
      sig = (await provider.request({
        method: "personal_sign",
        params: [utf8ToHex(payload), authorizedAddress],
      })) as string;
    } catch (err) {
      throw mapEthereumProviderError(err, name);
    }
    if (!sig || typeof sig !== "string") {
      throw new BridgeError("PROVIDER_ERROR", `${name} did not return a signature.`);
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
