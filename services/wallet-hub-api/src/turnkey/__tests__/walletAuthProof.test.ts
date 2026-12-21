import { describe, it, expect } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { ed25519 } from "@noble/curves/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex } from "@noble/hashes/utils";
import bs58 from "bs58";

import {
  WALLET_AUTH_CONNECT_MESSAGES,
  verifyWalletAuthProof,
} from "../walletAuthProof.js";

const ETH_MESSAGE = WALLET_AUTH_CONNECT_MESSAGES.ethereum[0]!;
const SOL_MESSAGE = WALLET_AUTH_CONNECT_MESSAGES.solana[0]!;

function personalSignDigest(message: string): Uint8Array {
  const msg = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(
    `\x19Ethereum Signed Message:\n${msg.length}`,
  );
  const combined = new Uint8Array(prefix.length + msg.length);
  combined.set(prefix, 0);
  combined.set(msg, prefix.length);
  return keccak_256(combined);
}

function ethWallet() {
  const priv = secp256k1.utils.randomPrivateKey();
  const compressed = bytesToHex(secp256k1.getPublicKey(priv, true));
  const uncompressed = secp256k1.getPublicKey(priv, false);
  const address = `0x${bytesToHex(keccak_256(uncompressed.subarray(1)).subarray(12))}`;
  const sign = (message: string) => {
    const sig = secp256k1.sign(personalSignDigest(message), priv);
    const v = (27 + sig.recovery).toString(16).padStart(2, "0");
    return `0x${sig.toCompactHex()}${v}`;
  };
  return { publicKey: compressed, address, sign };
}

function solWallet() {
  const priv = ed25519.utils.randomPrivateKey();
  const pub = ed25519.getPublicKey(priv);
  const sign = (message: string) =>
    bytesToHex(ed25519.sign(new TextEncoder().encode(message), priv));
  return { publicKey: bytesToHex(pub), address: bs58.encode(pub), sign };
}

describe("verifyWalletAuthProof", () => {
  it("accepts an Ethereum personal_sign proof over a known connect message", () => {
    const w = ethWallet();
    for (const connectMessage of WALLET_AUTH_CONNECT_MESSAGES.ethereum) {
      expect(
        verifyWalletAuthProof({
          walletChain: "ethereum",
          publicKey: w.publicKey,
          walletAddress: w.address,
          connectMessage,
          signature: w.sign(connectMessage),
        }),
      ).toBeNull();
    }
  });

  it("accepts an Ethereum proof whatever the address and signature casing", () => {
    const w = ethWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "ethereum",
        publicKey: `0x${w.publicKey.toUpperCase()}`,
        walletAddress: `0x${w.address.slice(2).toUpperCase()}`,
        connectMessage: ETH_MESSAGE,
        signature: w.sign(ETH_MESSAGE).toUpperCase().replace("0X", "0x"),
      }),
    ).toBeNull();
  });

  it("accepts a Solana ed25519 proof over a known connect message", () => {
    const w = solWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "solana",
        publicKey: w.publicKey,
        walletAddress: w.address,
        connectMessage: SOL_MESSAGE,
        signature: w.sign(SOL_MESSAGE),
      }),
    ).toBeNull();
  });

  it("refuses a message outside the allowlist, even validly signed", () => {
    const w = ethWallet();
    const message = "Approve this transaction";
    expect(
      verifyWalletAuthProof({
        walletChain: "ethereum",
        publicKey: w.publicKey,
        walletAddress: w.address,
        connectMessage: message,
        signature: w.sign(message),
      }),
    ).toBe("unknown-message");
  });

  it("refuses an attacker's signature claiming a victim's Ethereum key and address", () => {
    const victim = ethWallet();
    const attacker = ethWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "ethereum",
        publicKey: victim.publicKey,
        walletAddress: victim.address,
        connectMessage: ETH_MESSAGE,
        signature: attacker.sign(ETH_MESSAGE),
      }),
    ).toBe("key-mismatch");
  });

  it("refuses a valid Ethereum signature paired with someone else's address", () => {
    const w = ethWallet();
    const other = ethWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "ethereum",
        publicKey: w.publicKey,
        walletAddress: other.address,
        connectMessage: ETH_MESSAGE,
        signature: w.sign(ETH_MESSAGE),
      }),
    ).toBe("address-mismatch");
  });

  it("refuses an attacker's Solana signature under a victim's key", () => {
    const victim = solWallet();
    const attacker = solWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "solana",
        publicKey: victim.publicKey,
        walletAddress: victim.address,
        connectMessage: SOL_MESSAGE,
        signature: attacker.sign(SOL_MESSAGE),
      }),
    ).toBe("bad-signature");
  });

  it("refuses a Solana key paired with a different address", () => {
    const w = solWallet();
    const other = solWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "solana",
        publicKey: w.publicKey,
        walletAddress: other.address,
        connectMessage: SOL_MESSAGE,
        signature: w.sign(SOL_MESSAGE),
      }),
    ).toBe("address-mismatch");
  });

  it("refuses malformed signatures without throwing", () => {
    const eth = ethWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "ethereum",
        publicKey: eth.publicKey,
        walletAddress: eth.address,
        connectMessage: ETH_MESSAGE,
        signature: "0xzz",
      }),
    ).toBe("malformed-signature");
    const sol = solWallet();
    expect(
      verifyWalletAuthProof({
        walletChain: "solana",
        publicKey: sol.publicKey,
        walletAddress: sol.address,
        connectMessage: SOL_MESSAGE,
        signature: sol.sign(SOL_MESSAGE).slice(0, 64),
      }),
    ).toBe("malformed-signature");
  });
});
