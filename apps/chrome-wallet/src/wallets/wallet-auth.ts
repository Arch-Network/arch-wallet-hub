/**
 * External Ethereum (EIP-1193) and Solana (Phantom / Solflare) wallet auth
 * helpers for SIWE / SIWS Turnkey sub-organization onboarding and session
 * bootstrapping.
 */
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { toDerSignature } from "@turnkey/crypto";
import { withWalletWindowHeld } from "../utils/wallet-autoclose";
import type {
  BridgeRequest,
  BridgeResponse,
  BridgeWalletAuthConnectResult,
  BridgeWalletAuthSignResult,
} from "./bridge/protocol";

export type WalletAuthChain = "ethereum" | "solana";

export type WalletAuthCurveType =
  | "API_KEY_CURVE_SECP256K1"
  | "API_KEY_CURVE_ED25519";

export interface WalletAuthConnection {
  chain: WalletAuthChain;
  address: string;
  /** Compressed secp256k1 hex (66 chars) for ETH, or 32-byte ed25519 hex (64 chars) for SOL. */
  publicKeyHex: string;
  curveType: WalletAuthCurveType;
  providerName: string;
  /** The exact connect message the wallet signed; the Hub verifies the pair before creating a sub-org. */
  connectMessage: string;
  /** EIP-191 personal_sign r||s||v hex (ETH) or 64-byte ed25519 hex (SOL) over connectMessage. */
  signatureHex: string;
}

export interface Eip1193Provider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  isPhantom?: boolean;
  isBraveWallet?: boolean;
  providers?: Eip1193Provider[];
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export interface SolanaWalletProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBase58(): string; toBytes(): Uint8Array };
  connect(): Promise<{ publicKey?: { toBase58(): string; toBytes(): Uint8Array } } | void>;
  signMessage(
    message: Uint8Array,
    display?: "utf8" | "hex",
  ): Promise<{ signature: Uint8Array } | Uint8Array>;
}

const ETH_CONNECT_MESSAGE =
  "Sign in to Arch Wallet\n\nAuthorize this Ethereum wallet to authenticate your Arch Wallet sub-organization.";

const SOL_CONNECT_MESSAGE =
  "Sign in to Arch Wallet\n\nAuthorize this Solana wallet to authenticate your Arch Wallet sub-organization.";

function rankWindowEthereumProvider(provider: Eip1193Provider): number {
  if (provider.isMetaMask && !provider.isPhantom && !provider.isRabby && !provider.isBraveWallet) {
    return 1;
  }
  if (provider.isRabby) {
    return 2;
  }
  if (!provider.isPhantom) {
    return 3;
  }
  return 4;
}

export function detectEthereumProvider(): {
  provider: Eip1193Provider;
  name: string;
} | null {
  const win = globalThis as unknown as { ethereum?: Eip1193Provider };
  const eth = win.ethereum;
  if (!eth) return null;

  const candidates: Eip1193Provider[] = [];
  const seen = new Set<Eip1193Provider>();
  const add = (p: Eip1193Provider | undefined) => {
    if (!p || typeof p.request !== "function" || seen.has(p)) return;
    seen.add(p);
    candidates.push(p);
  };

  if (Array.isArray(eth.providers)) {
    for (const p of eth.providers) add(p);
  }
  add(eth);

  if (candidates.length === 0) return null;

  let best = candidates[0]!;
  let bestRank = rankWindowEthereumProvider(best);
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i]!;
    const rank = rankWindowEthereumProvider(candidate);
    if (rank < bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }

  const name = best.isRabby
    ? "Rabby"
    : best.isPhantom
      ? "Phantom"
      : best.isMetaMask
        ? "MetaMask"
        : "Ethereum Wallet";
  return { provider: best, name };
}

export function detectSolanaProvider(): {
  provider: SolanaWalletProvider;
  name: string;
} | null {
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

/**
 * Compute EIP-191 personal_sign message digest:
 * keccak256("\x19Ethereum Signed Message:\n" + len + message)
 */
export function hashPersonalMessage(message: string): Uint8Array {
  const msgBytes = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(
    `\x19Ethereum Signed Message:\n${msgBytes.length}`,
  );
  const combined = new Uint8Array(prefix.length + msgBytes.length);
  combined.set(prefix, 0);
  combined.set(msgBytes, prefix.length);
  return keccak_256(combined);
}

/**
 * Recover the compressed 33-byte secp256k1 public key hex from an EIP-191
 * personal_sign signature (65 bytes: r || s || v).
 */
export function recoverEthereumCompressedPublicKey(
  message: string,
  signatureHex: string,
): string {
  const clean = signatureHex.replace(/^0x/i, "");
  if (clean.length !== 130) {
    throw new Error("Invalid Ethereum signature length");
  }
  const sigBytes = hexToBytes(clean);
  const compact = sigBytes.slice(0, 64);
  let v = sigBytes[64]!;
  if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) {
    throw new Error(`Invalid Ethereum signature recovery id: ${sigBytes[64]}`);
  }
  const digest = hashPersonalMessage(message);
  const sig = secp256k1.Signature.fromCompact(compact).addRecoveryBit(v);
  const point = sig.recoverPublicKey(digest);
  return point.toHex(true);
}

function hasExtensionRuntime(): boolean {
  return (
    typeof chrome !== "undefined" &&
    typeof chrome.runtime?.sendMessage === "function"
  );
}

async function requestWalletAuthViaBridge<T>(request: BridgeRequest): Promise<T> {
  try {
    const response: BridgeResponse<T> | undefined = await withWalletWindowHeld(() =>
      chrome.runtime.sendMessage({
        type: "EXTERNAL_WALLET_REQUEST",
        request,
      }),
    );
    if (!response) {
      throw new Error("The wallet connection didn't respond. Try again.");
    }
    if (!response.success) {
      throw new Error(response.error);
    }
    return response.data;
  } finally {
    chrome.runtime.sendMessage({ type: "CLOSE_EXTERNAL_CONNECTOR" }).catch(() => {});
  }
}

/**
 * Connect to an EIP-1193 Ethereum wallet (MetaMask, Rabby, etc.) and derive
 * its compressed secp256k1 public key via a one-time `personal_sign` prompt.
 */
export async function connectEthereumWallet(): Promise<WalletAuthConnection> {
  const detected = detectEthereumProvider();
  if (!detected) {
    if (hasExtensionRuntime()) {
      const res = await requestWalletAuthViaBridge<BridgeWalletAuthConnectResult>({
        provider: "ethereum",
        method: "walletAuthConnect",
        args: { message: ETH_CONNECT_MESSAGE },
      });
      if (!res.signatureHex) {
        throw new Error("Ethereum wallet did not return a signature.");
      }
      const publicKeyHex = recoverEthereumCompressedPublicKey(
        ETH_CONNECT_MESSAGE,
        res.signatureHex,
      );
      return {
        chain: "ethereum",
        address: res.address,
        publicKeyHex,
        curveType: "API_KEY_CURVE_SECP256K1",
        providerName: res.providerName,
        connectMessage: ETH_CONNECT_MESSAGE,
        signatureHex: res.signatureHex.replace(/^0x/i, ""),
      };
    }
    throw new Error(
      'No Ethereum wallet detected. Make sure MetaMask or Rabby is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
    );
  }
  let accounts: string[] | undefined;
  try {
    accounts = (await detected.provider.request({
      method: "eth_accounts",
    })) as string[] | undefined;
  } catch {
    accounts = undefined;
  }
  let address = Array.isArray(accounts) ? accounts[0] : undefined;
  if (!address || typeof address !== "string") {
    accounts = (await detected.provider.request({
      method: "eth_requestAccounts",
    })) as string[] | undefined;
    address = Array.isArray(accounts) ? accounts[0] : undefined;
  }
  if (!address || typeof address !== "string") {
    throw new Error("Ethereum wallet did not return an account address.");
  }

  const msgHex = `0x${bytesToHex(new TextEncoder().encode(ETH_CONNECT_MESSAGE))}`;
  const signature = (await detected.provider.request({
    method: "personal_sign",
    params: [msgHex, address],
  })) as string;
  if (!signature || typeof signature !== "string") {
    throw new Error("Ethereum wallet did not return a signature.");
  }

  const publicKeyHex = recoverEthereumCompressedPublicKey(
    ETH_CONNECT_MESSAGE,
    signature,
  );

  return {
    chain: "ethereum",
    address,
    publicKeyHex,
    curveType: "API_KEY_CURVE_SECP256K1",
    providerName: detected.name,
    connectMessage: ETH_CONNECT_MESSAGE,
    signatureHex: signature.replace(/^0x/i, ""),
  };
}

/**
 * Connect to a Solana wallet (Phantom, Solflare, etc.) and return its
 * 32-byte Ed25519 public key hex and base58 address.
 */
export async function connectSolanaWallet(): Promise<WalletAuthConnection> {
  const detected = detectSolanaProvider();
  if (!detected) {
    if (hasExtensionRuntime()) {
      const res = await requestWalletAuthViaBridge<BridgeWalletAuthConnectResult>({
        provider: "solana",
        method: "walletAuthConnect",
        args: { message: SOL_CONNECT_MESSAGE },
      });
      if (!res.publicKeyHex) {
        throw new Error("Solana wallet did not return a public key.");
      }
      if (!res.signatureHex) {
        throw new Error("Solana wallet did not return a signature.");
      }
      return {
        chain: "solana",
        address: res.address,
        publicKeyHex: res.publicKeyHex,
        curveType: "API_KEY_CURVE_ED25519",
        providerName: res.providerName,
        connectMessage: SOL_CONNECT_MESSAGE,
        signatureHex: res.signatureHex,
      };
    }
    throw new Error(
      'No Solana wallet detected. Make sure Phantom or Solflare is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
    );
  }
  const res = await detected.provider.connect();
  const pk = (res && "publicKey" in res ? res.publicKey : undefined) ?? detected.provider.publicKey;
  if (!pk || typeof pk.toBytes !== "function" || typeof pk.toBase58 !== "function") {
    throw new Error("Solana wallet did not return a public key.");
  }
  const publicKeyHex = bytesToHex(pk.toBytes());
  const address = pk.toBase58();

  const signed = await detected.provider.signMessage(
    new TextEncoder().encode(SOL_CONNECT_MESSAGE),
    "utf8",
  );
  const sigBytes = signed instanceof Uint8Array ? signed : signed.signature;
  if (!(sigBytes instanceof Uint8Array)) {
    throw new Error("Solana wallet did not return a signature.");
  }

  return {
    chain: "solana",
    address,
    publicKeyHex,
    curveType: "API_KEY_CURVE_ED25519",
    providerName: detected.name,
    connectMessage: SOL_CONNECT_MESSAGE,
    signatureHex: bytesToHex(sigBytes),
  };
}

/**
 * Sign a UTF-8 Turnkey activity payload using the connected Ethereum or
 * Solana wallet and return the raw signature hex (without 0x prefix).
 */
export async function signWalletAuthPayload(
  chain: WalletAuthChain,
  address: string,
  payload: string,
): Promise<string> {
  if (chain === "ethereum") {
    const detected = detectEthereumProvider();
    if (!detected) {
      if (hasExtensionRuntime()) {
        const res = await requestWalletAuthViaBridge<BridgeWalletAuthSignResult>({
          provider: "ethereum",
          method: "walletAuthSign",
          args: { address, payload },
        });
        return res.signatureHex;
      }
      throw new Error(
        'No Ethereum wallet detected. Make sure MetaMask or Rabby is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
      );
    }
    const msgHex = `0x${bytesToHex(new TextEncoder().encode(payload))}`;
    const sig = (await detected.provider.request({
      method: "personal_sign",
      params: [msgHex, address],
    })) as string;
    if (!sig || typeof sig !== "string") {
      throw new Error("Ethereum wallet did not return a signature.");
    }
    return sig.replace(/^0x/i, "");
  }

  const detected = detectSolanaProvider();
  if (!detected) {
    if (hasExtensionRuntime()) {
      const res = await requestWalletAuthViaBridge<BridgeWalletAuthSignResult>({
        provider: "solana",
        method: "walletAuthSign",
        args: { address, payload },
      });
      return res.signatureHex;
    }
    throw new Error(
      'No Solana wallet detected. Make sure Phantom or Solflare is installed and has Site access set to "On all sites" in chrome://extensions, then try again.',
    );
  }
  const msgBytes = new TextEncoder().encode(payload);
  const signed = await detected.provider.signMessage(msgBytes, "utf8");
  const sigBytes = signed instanceof Uint8Array ? signed : signed.signature;
  if (!(sigBytes instanceof Uint8Array)) {
    throw new Error("Solana wallet did not return a signature.");
  }
  return bytesToHex(sigBytes);
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Format a Turnkey X-Stamp header value for an external wallet API key.
 */
export function buildTurnkeyWalletStamp(args: {
  chain: WalletAuthChain;
  publicKeyHex: string;
  signatureHex: string;
}): string {
  const scheme =
    args.chain === "ethereum"
      ? "SIGNATURE_SCHEME_TK_API_SECP256K1_EIP191"
      : "SIGNATURE_SCHEME_TK_API_ED25519";
  const signature =
    args.chain === "ethereum"
      ? toDerSignature(args.signatureHex.replace(/^0x/i, ""))
      : args.signatureHex;
  return toBase64Url(
    JSON.stringify({
      publicKey: args.publicKeyHex,
      scheme,
      signature,
    }),
  );
}
