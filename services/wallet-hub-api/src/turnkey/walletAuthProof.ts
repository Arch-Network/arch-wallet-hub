import { secp256k1 } from "@noble/curves/secp256k1";
import { ed25519 } from "@noble/curves/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import bs58 from "bs58";

// The exact texts each client has the wallet sign at connect. A signature
// over one of these is the possession proof POST /turnkey/wallet-wallets
// requires before it roots a sub-org on the submitted key. Free-form
// messages are refused so a signature minted for anything else can never
// double as a proof; adding a client means adding its text here.
// ponytail: static messages, move to server-issued nonces if replay of a
// leaked connect signature ever matters (it only recreates the signer's
// own binding today).
const connectMessage = (product: string, chain: "Ethereum" | "Solana") =>
  `Sign in to ${product}\n\nAuthorize this ${chain} wallet to authenticate your Arch Wallet sub-organization.`;

export const WALLET_AUTH_CONNECT_MESSAGES: Record<
  "ethereum" | "solana",
  readonly string[]
> = {
  ethereum: [
    connectMessage("Arch Wallet", "Ethereum"),
    connectMessage("Arch Prime", "Ethereum"),
  ],
  solana: [
    connectMessage("Arch Wallet", "Solana"),
    connectMessage("Arch Prime", "Solana"),
  ],
};

export type WalletAuthProofError =
  | "unknown-message"
  | "malformed-signature"
  | "bad-signature"
  | "key-mismatch"
  | "address-mismatch";

export interface WalletAuthProof {
  walletChain: "ethereum" | "solana";
  /** Compressed secp256k1 hex (ETH) or 32-byte ed25519 hex (SOL), 0x optional. */
  publicKey: string;
  walletAddress: string;
  /** The exact connect message the wallet signed. */
  connectMessage: string;
  /** EIP-191 personal_sign r||s||v hex (ETH) or 64-byte ed25519 hex (SOL), 0x optional. */
  signature: string;
}

function personalSignDigest(message: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode(
    `\x19Ethereum Signed Message:\n${message.length}`,
  );
  const combined = new Uint8Array(prefix.length + message.length);
  combined.set(prefix, 0);
  combined.set(message, prefix.length);
  return keccak_256(combined);
}

/**
 * Verify that `signature` over `connectMessage` was made by `publicKey` and
 * that `publicKey` controls `walletAddress`. Returns null when the proof
 * holds, else why it does not.
 */
export function verifyWalletAuthProof(
  proof: WalletAuthProof,
): WalletAuthProofError | null {
  if (
    !WALLET_AUTH_CONNECT_MESSAGES[proof.walletChain].includes(
      proof.connectMessage,
    )
  ) {
    return "unknown-message";
  }

  let signature: Uint8Array;
  let publicKey: Uint8Array;
  try {
    signature = hexToBytes(proof.signature.replace(/^0x/i, ""));
    publicKey = hexToBytes(proof.publicKey.replace(/^0x/i, ""));
  } catch {
    return "malformed-signature";
  }
  const message = new TextEncoder().encode(proof.connectMessage);

  if (proof.walletChain === "solana") {
    if (signature.length !== 64 || publicKey.length !== 32) {
      return "malformed-signature";
    }
    let ok = false;
    try {
      ok = ed25519.verify(signature, message, publicKey);
    } catch {
      ok = false;
    }
    if (!ok) return "bad-signature";
    // On Solana the address IS the public key, base58-encoded.
    if (bs58.encode(publicKey) !== proof.walletAddress) {
      return "address-mismatch";
    }
    return null;
  }

  if (signature.length !== 65) return "malformed-signature";
  let v = signature[64]!;
  if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) return "malformed-signature";

  let recovered;
  try {
    recovered = secp256k1.Signature.fromCompact(signature.slice(0, 64))
      .addRecoveryBit(v)
      .recoverPublicKey(personalSignDigest(message));
  } catch {
    return "bad-signature";
  }
  if (recovered.toHex(true).toLowerCase() !== bytesToHex(publicKey).toLowerCase()) {
    return "key-mismatch";
  }
  const uncompressed = recovered.toRawBytes(false);
  const address = `0x${bytesToHex(keccak_256(uncompressed.subarray(1)).subarray(12))}`;
  if (address !== proof.walletAddress.toLowerCase()) {
    return "address-mismatch";
  }
  return null;
}
