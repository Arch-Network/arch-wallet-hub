/**
 * Phantom Bitcoin provider, via `window.phantom?.bitcoin`
 * (docs.phantom.com/bitcoin/provider-api-reference).
 *
 * Phantom exposes separate payment (P2WPKH) and ordinals (P2TR) addresses,
 * similar to Xverse. It does not expose a chain-reporting RPC, so network
 * validation checks the address encoding and records `chainVerified: false`.
 */
import { addressTypeOf } from "../../state/account-addresses";
import type { BtcAddressType } from "../../state/types";
import { detectBtcNetwork } from "../../utils/addressNetwork";
import { BridgeError, bridgeErrors } from "./errors";
import { waitForProvider } from "./detect";
import type { BridgeAddress, BridgeConnectResult, BridgeNetwork, BridgeRequest } from "./protocol";

export interface PhantomBtcAccount {
  address: string;
  addressType?: string;
  publicKey?: string;
  purpose?: string;
}

export interface PhantomBtcProvider {
  requestAccounts(): Promise<PhantomBtcAccount[]>;
  signMessage?(address: string, message: Uint8Array): Promise<{ signature: Uint8Array | string }>;
  signPSBT?(
    psbt: Uint8Array,
    options: { inputsToSign: Array<{ address: string; signingIndexes: number[]; sigHash?: number }> },
  ): Promise<Uint8Array>;
}

declare global {
  interface Window {
    phantom?: {
      bitcoin?: PhantomBtcProvider;
    };
  }
}

const LABEL = "Phantom";
const KNOWN_TYPES: BtcAddressType[] = ["p2tr", "p2wpkh", "p2sh", "p2pkh"];

async function provider(): Promise<PhantomBtcProvider> {
  const p = await waitForProvider(() => window.phantom?.bitcoin);
  if (!p) throw bridgeErrors.missing(LABEL);
  return p;
}

function assertAddressNetwork(network: BridgeNetwork, addresses: string[]): void {
  for (const address of addresses) {
    if (detectBtcNetwork(address) !== network) {
      throw bridgeErrors.wrongNetwork(LABEL, network, network === "mainnet" ? "a test network" : "Mainnet");
    }
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function toPhantomBridgeAddress(a: PhantomBtcAccount): BridgeAddress | null {
  if (a.purpose !== "payment" && a.purpose !== "ordinals") return null;
  if (!a.address) return null;
  const reported = a.addressType ?? "";
  return {
    address: a.address,
    publicKeyHex: a.publicKey || "",
    purposes: [a.purpose === "payment" ? "payment" : "ordinals"],
    addressType: KNOWN_TYPES.includes(reported as BtcAddressType)
      ? (reported as BtcAddressType)
      : addressTypeOf(a.address),
  };
}

export async function phantomConnect(network: BridgeNetwork): Promise<BridgeConnectResult> {
  const p = await provider();
  const accounts = await p.requestAccounts();
  const addresses = (accounts ?? [])
    .map(toPhantomBridgeAddress)
    .filter((a): a is BridgeAddress => a !== null);
  if (addresses.length === 0) {
    throw new BridgeError("PROVIDER_ERROR", "Phantom didn't return an account.");
  }
  const identity =
    addresses.find((a) => a.purposes.includes("ordinals") && a.addressType === "p2tr") ??
    addresses.find((a) => a.addressType === "p2tr");
  if (!identity) throw bridgeErrors.notTaproot(LABEL);
  assertAddressNetwork(
    network,
    addresses.map((a) => a.address),
  );
  return {
    provider: "phantom",
    address: identity.address,
    publicKeyHex: identity.publicKeyHex,
    addresses,
    network,
    chainVerified: false,
  };
}

export async function phantomSign(req: Exclude<BridgeRequest, { method: "connect" }>): Promise<unknown> {
  const p = await provider();
  const { address } = req.args;
  assertAddressNetwork(req.args.network, [address]);

  if (req.method === "signMessage") {
    if (!p.signMessage) throw bridgeErrors.unsupported("This version of Phantom can't sign messages.");
    const res = await p.signMessage(address, new TextEncoder().encode(req.args.message));
    const sig = res?.signature;
    if (!sig) throw new BridgeError("PROVIDER_ERROR", "Phantom didn't return a signature.");
    const signature = typeof sig === "string" ? sig : bytesToBase64(sig);
    return { signature, schemeHint: "bip322" };
  }

  if (!p.signPSBT) throw bridgeErrors.unsupported("This version of Phantom can't sign transactions.");
  const signingIndexes = req.method === "signBtcPsbt" ? req.args.inputIndexes : [0];
  const signedBytes = await p.signPSBT(base64ToBytes(req.args.psbtBase64), {
    inputsToSign: [{ address, signingIndexes }],
  });
  if (!signedBytes || signedBytes.length === 0) {
    throw new BridgeError("PROVIDER_ERROR", "Phantom didn't return a signed transaction.");
  }
  return { signedPsbtBase64: bytesToBase64(signedBytes) };
}
