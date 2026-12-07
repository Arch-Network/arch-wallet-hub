import { describe, it, expect, vi, afterEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import {
  buildTurnkeyWalletStamp,
  connectEthereumWallet,
  connectSolanaWallet,
  hashPersonalMessage,
  recoverEthereumCompressedPublicKey,
} from "../wallet-auth";

afterEach(() => {
  delete (globalThis as any).ethereum;
  delete (globalThis as any).phantom;
  delete (globalThis as any).solflare;
  delete (globalThis as any).solana;
});

describe("wallet-auth", () => {
  it("recovers the exact compressed secp256k1 public key from an EIP-191 personal_sign signature", () => {
    const privKey = secp256k1.utils.randomPrivateKey();
    const expectedPubKey = bytesToHex(secp256k1.getPublicKey(privKey, true));
    const message = "Sign in to Arch Wallet";
    const digest = hashPersonalMessage(message);
    const sig = secp256k1.sign(digest, privKey);
    const rsvHex = `0x${sig.toCompactHex()}${(sig.recovery + 27).toString(16).padStart(2, "0")}`;

    const recovered = recoverEthereumCompressedPublicKey(message, rsvHex);
    expect(recovered).toBe(expectedPubKey);
  });

  it("connects an EIP-1193 Ethereum wallet and returns secp256k1 connection metadata", async () => {
    const privKey = secp256k1.utils.randomPrivateKey();
    const expectedPubKey = bytesToHex(secp256k1.getPublicKey(privKey, true));

    (globalThis as any).ethereum = {
      isMetaMask: true,
      request: vi.fn().mockImplementation(async ({ method, params }: { method: string; params?: string[] }) => {
        if (method === "eth_requestAccounts") {
          return ["0x1234567890abcdef1234567890abcdef12345678"];
        }
        if (method === "personal_sign") {
          const msgHex = (params?.[0] ?? "").replace(/^0x/, "");
          const msgBytes = new Uint8Array(msgHex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
          const msg = new TextDecoder().decode(msgBytes);
          const digest = hashPersonalMessage(msg);
          const sig = secp256k1.sign(digest, privKey);
          return `0x${sig.toCompactHex()}${(sig.recovery + 27).toString(16).padStart(2, "0")}`;
        }
        throw new Error(`Unexpected method ${method}`);
      }),
    };

    const conn = await connectEthereumWallet();
    expect(conn).toEqual({
      chain: "ethereum",
      address: "0x1234567890abcdef1234567890abcdef12345678",
      publicKeyHex: expectedPubKey,
      curveType: "API_KEY_CURVE_SECP256K1",
      providerName: "MetaMask",
    });
  });

  it("connects a Phantom Solana wallet and returns ed25519 connection metadata", async () => {
    const pubBytes = new Uint8Array(32).fill(0xab);
    (globalThis as any).phantom = {
      solana: {
        isPhantom: true,
        connect: vi.fn().mockResolvedValue({
          publicKey: {
            toBase58: () => "So11111111111111111111111111111111111111112",
            toBytes: () => pubBytes,
          },
        }),
        signMessage: vi.fn(),
      },
    };

    const conn = await connectSolanaWallet();
    expect(conn).toEqual({
      chain: "solana",
      address: "So11111111111111111111111111111111111111112",
      publicKeyHex: "ab".repeat(32),
      curveType: "API_KEY_CURVE_ED25519",
      providerName: "Phantom",
    });
  });

  it("formats Turnkey X-Stamp base64url JSON with the right curve scheme", () => {
    const ethStamp = buildTurnkeyWalletStamp({
      chain: "ethereum",
      publicKeyHex: "02" + "aa".repeat(32),
      signatureHex: "bb".repeat(65),
    });
    const decodedEth = JSON.parse(atob(ethStamp.replace(/-/g, "+").replace(/_/g, "/")));
    expect(decodedEth).toEqual({
      publicKey: "02" + "aa".repeat(32),
      scheme: "SIGNATURE_SCHEME_TK_API_SECP256K1",
      signature: "bb".repeat(65),
    });

    const solStamp = buildTurnkeyWalletStamp({
      chain: "solana",
      publicKeyHex: "cc".repeat(32),
      signatureHex: "dd".repeat(64),
    });
    const decodedSol = JSON.parse(atob(solStamp.replace(/-/g, "+").replace(/_/g, "/")));
    expect(decodedSol.scheme).toBe("SIGNATURE_SCHEME_TK_API_ED25519");
  });
});
