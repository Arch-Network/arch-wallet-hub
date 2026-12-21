import { describe, it, expect, vi, afterEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import {
  buildTurnkeyWalletStamp,
  connectEthereumWallet,
  connectSolanaWallet,
  hashPersonalMessage,
  recoverEthereumCompressedPublicKey,
  signWalletAuthPayload,
} from "../wallet-auth";
import { handleBridgeRequest } from "../bridge/handle";

afterEach(() => {
  delete (globalThis as any).ethereum;
  delete (globalThis as any).phantom;
  delete (globalThis as any).solflare;
  delete (globalThis as any).solana;
  delete (globalThis as any).chrome;
});

const ETH_CONNECT_TEST_MESSAGE =
  "Sign in to Arch Wallet\n\nAuthorize this Ethereum wallet to authenticate your Arch Wallet sub-organization.";
const SOL_CONNECT_TEST_MESSAGE =
  "Sign in to Arch Wallet\n\nAuthorize this Solana wallet to authenticate your Arch Wallet sub-organization.";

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
      connectMessage: ETH_CONNECT_TEST_MESSAGE,
      signatureHex: expect.stringMatching(/^[0-9a-f]{130}$/),
    });
    expect(recoverEthereumCompressedPublicKey(conn.connectMessage, conn.signatureHex)).toBe(expectedPubKey);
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
        signMessage: vi.fn().mockResolvedValue({ signature: new Uint8Array(64).fill(0x5c) }),
      },
    };

    const conn = await connectSolanaWallet();
    expect(conn).toEqual({
      chain: "solana",
      address: "So11111111111111111111111111111111111111112",
      publicKeyHex: "ab".repeat(32),
      curveType: "API_KEY_CURVE_ED25519",
      providerName: "Phantom",
      connectMessage: SOL_CONNECT_TEST_MESSAGE,
      signatureHex: "5c".repeat(64),
    });
  });

  it("formats Turnkey X-Stamp base64url JSON with the right curve scheme", () => {
    const ethStamp = buildTurnkeyWalletStamp({
      chain: "ethereum",
      publicKeyHex: "02" + "aa".repeat(32),
      signatureHex: "bb".repeat(65),
    });
    const decodedEth = JSON.parse(atob(ethStamp.replace(/-/g, "+").replace(/_/g, "/")));
    expect(decodedEth.publicKey).toBe("02" + "aa".repeat(32));
    expect(decodedEth.scheme).toBe("SIGNATURE_SCHEME_TK_API_SECP256K1_EIP191");
    expect(decodedEth.signature).toMatch(/^30[0-9a-f]+$/);

    const solStamp = buildTurnkeyWalletStamp({
      chain: "solana",
      publicKeyHex: "cc".repeat(32),
      signatureHex: "dd".repeat(64),
    });
    const decodedSol = JSON.parse(atob(solStamp.replace(/-/g, "+").replace(/_/g, "/")));
    expect(decodedSol.scheme).toBe("SIGNATURE_SCHEME_TK_API_ED25519");
  });

  it("falls back to EXTERNAL_WALLET_REQUEST bridge for Ethereum connect and sign when window.ethereum is absent", async () => {
    const privKey = secp256k1.utils.randomPrivateKey();
    const expectedPubKey = bytesToHex(secp256k1.getPublicKey(privKey, true));

    const sendMessage = vi.fn().mockImplementation(async (msg: any) => {
      if (msg.type === "CLOSE_EXTERNAL_CONNECTOR") return { ok: true };
      if (msg.type === "EXTERNAL_WALLET_REQUEST") {
        if (msg.request.method === "walletAuthConnect") {
          const digest = hashPersonalMessage(msg.request.args.message);
          const sig = secp256k1.sign(digest, privKey);
          return {
            success: true,
            data: {
              chain: "ethereum",
              address: "0x1234567890abcdef1234567890abcdef12345678",
              signatureHex: `0x${sig.toCompactHex()}${(sig.recovery + 27).toString(16).padStart(2, "0")}`,
              providerName: "MetaMask",
            },
          };
        }
        if (msg.request.method === "walletAuthSign") {
          return {
            success: true,
            data: { signatureHex: "ab".repeat(65) },
          };
        }
      }
      throw new Error(`Unexpected message: ${JSON.stringify(msg)}`);
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    const conn = await connectEthereumWallet();
    expect(conn).toEqual({
      chain: "ethereum",
      address: "0x1234567890abcdef1234567890abcdef12345678",
      publicKeyHex: expectedPubKey,
      curveType: "API_KEY_CURVE_SECP256K1",
      providerName: "MetaMask",
      connectMessage: ETH_CONNECT_TEST_MESSAGE,
      signatureHex: expect.stringMatching(/^[0-9a-f]{130}$/),
    });

    const sig = await signWalletAuthPayload("ethereum", conn.address, '{"type":"ACTIVITY_TYPE_STAMP_LOGIN"}');
    expect(sig).toBe("ab".repeat(65));
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "EXTERNAL_WALLET_REQUEST",
        request: expect.objectContaining({ provider: "ethereum", method: "walletAuthConnect" }),
      }),
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "EXTERNAL_WALLET_REQUEST",
        request: expect.objectContaining({ provider: "ethereum", method: "walletAuthSign" }),
      }),
    );
  });

  it("falls back to EXTERNAL_WALLET_REQUEST bridge for Solana connect and sign when window.phantom is absent", async () => {
    const sendMessage = vi.fn().mockImplementation(async (msg: any) => {
      if (msg.type === "CLOSE_EXTERNAL_CONNECTOR") return { ok: true };
      if (msg.type === "EXTERNAL_WALLET_REQUEST") {
        if (msg.request.method === "walletAuthConnect") {
          return {
            success: true,
            data: {
              chain: "solana",
              address: "So11111111111111111111111111111111111111112",
              publicKeyHex: "cd".repeat(32),
              signatureHex: "1f".repeat(64),
              providerName: "Phantom",
            },
          };
        }
        if (msg.request.method === "walletAuthSign") {
          return {
            success: true,
            data: { signatureHex: "ef".repeat(64) },
          };
        }
      }
      throw new Error(`Unexpected message: ${JSON.stringify(msg)}`);
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    const conn = await connectSolanaWallet();
    expect(conn).toEqual({
      chain: "solana",
      address: "So11111111111111111111111111111111111111112",
      publicKeyHex: "cd".repeat(32),
      curveType: "API_KEY_CURVE_ED25519",
      providerName: "Phantom",
      connectMessage: SOL_CONNECT_TEST_MESSAGE,
      signatureHex: "1f".repeat(64),
    });

    const sig = await signWalletAuthPayload("solana", conn.address, '{"type":"ACTIVITY_TYPE_STAMP_LOGIN"}');
    expect(sig).toBe("ef".repeat(64));
  });

  it("handles ethereum and solana walletAuth requests in handleBridgeRequest", async () => {
    (globalThis as any).ethereum = {
      isRabby: true,
      request: vi.fn().mockImplementation(async ({ method }: { method: string }) => {
        if (method === "eth_requestAccounts") return ["0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"];
        if (method === "personal_sign") return `0x${"11".repeat(65)}`;
        throw new Error(`Unexpected ${method}`);
      }),
    };

    const ethConn = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });
    expect(ethConn).toEqual({
      success: true,
      data: {
        chain: "ethereum",
        address: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        signatureHex: `0x${"11".repeat(65)}`,
        providerName: "Rabby",
      },
    });

    const ethSign = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthSign",
      args: { address: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd", payload: "hello" },
    });
    expect(ethSign).toEqual({
      success: true,
      data: { signatureHex: "11".repeat(65) },
    });

    const pubBytes = new Uint8Array(32).fill(0x22);
    const sigBytes = new Uint8Array(64).fill(0x33);
    (globalThis as any).phantom = {
      solana: {
        isPhantom: true,
        connect: vi.fn().mockResolvedValue({
          publicKey: { toBase58: () => "So11111111111111111111111111111111111111112", toBytes: () => pubBytes },
        }),
        signMessage: vi.fn().mockResolvedValue({ signature: sigBytes }),
      },
    };

    const solConn = await handleBridgeRequest({
      provider: "solana",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });
    expect(solConn).toEqual({
      success: true,
      data: {
        chain: "solana",
        address: "So11111111111111111111111111111111111111112",
        publicKeyHex: "22".repeat(32),
        signatureHex: "33".repeat(64),
        providerName: "Phantom",
      },
    });

    const solSign = await handleBridgeRequest({
      provider: "solana",
      method: "walletAuthSign",
      args: { address: "So11111111111111111111111111111111111111112", payload: "hello" },
    });
    expect(solSign).toEqual({
      success: true,
      data: { signatureHex: "33".repeat(64) },
    });
  });

  it("prefers MetaMask over Phantom when both announce via EIP-6963 and Phantom hijacks window.ethereum", async () => {
    const phantomRequest = vi.fn().mockRejectedValue(new Error("Phantom should not be called"));
    const metamaskRequest = vi.fn().mockImplementation(async ({ method }: { method: string }) => {
      if (method === "eth_requestAccounts") return ["0x2222222222222222222222222222222222222222"];
      if (method === "personal_sign") return `0x${"aa".repeat(65)}`;
      throw new Error(`Unexpected ${method}`);
    });

    const phantomProvider = { isPhantom: true, request: phantomRequest };
    const metamaskProvider = { isMetaMask: true, request: metamaskRequest };

    // Phantom hijacks window.ethereum
    (globalThis as any).ethereum = phantomProvider;

    const listeners = new Map<string, Set<(e: Event) => void>>();
    const mockWindow = {
      addEventListener: (type: string, fn: (e: Event) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (e: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (event: Event) => {
        if (event.type === "eip6963:requestProvider") {
          const announce = (detail: unknown) => {
            const ev = Object.assign(new Event("eip6963:announceProvider"), { detail });
            for (const fn of listeners.get("eip6963:announceProvider") ?? []) fn(ev);
          };
          // Phantom announces first, MetaMask announces shortly after
          announce({
            info: { name: "Phantom", rdns: "app.phantom" },
            provider: phantomProvider,
          });
          setTimeout(() => {
            announce({
              info: { name: "MetaMask", rdns: "io.metamask" },
              provider: metamaskProvider,
            });
          }, 20);
        }
        return true;
      },
    };
    const origWindow = (globalThis as any).window;
    (globalThis as any).window = mockWindow;

    try {
      const ethConn = await handleBridgeRequest({
        provider: "ethereum",
        method: "walletAuthConnect",
        args: { message: "Sign in" },
      });

      expect(ethConn).toEqual({
        success: true,
        data: {
          chain: "ethereum",
          address: "0x2222222222222222222222222222222222222222",
          signatureHex: `0x${"aa".repeat(65)}`,
          providerName: "MetaMask",
        },
      });
      expect(metamaskRequest).toHaveBeenCalled();
      expect(phantomRequest).not.toHaveBeenCalled();
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = origWindow;
      }
    }
  });

  it("reuses eth_accounts without calling eth_requestAccounts when already authorized", async () => {
    const request = vi.fn().mockImplementation(async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return ["0x3333333333333333333333333333333333333333"];
      if (method === "eth_requestAccounts") throw new Error("Should not call eth_requestAccounts");
      if (method === "personal_sign") return `0x${"cc".repeat(65)}`;
      throw new Error(`Unexpected ${method}`);
    });
    (globalThis as any).ethereum = { isMetaMask: true, request };

    const res = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });

    expect(res).toEqual({
      success: true,
      data: {
        chain: "ethereum",
        address: "0x3333333333333333333333333333333333333333",
        signatureHex: `0x${"cc".repeat(65)}`,
        providerName: "MetaMask",
      },
    });
    expect(request).toHaveBeenCalledWith({ method: "eth_accounts" });
    expect(request).not.toHaveBeenCalledWith({ method: "eth_requestAccounts" });
  });

  it("maps only EIP-1193 code 4001 to USER_REJECTED, surfaces -32002 as pending request, and preserves other error messages", async () => {
    // 1. Exact code 4001 -> USER_REJECTED
    (globalThis as any).ethereum = {
      isMetaMask: true,
      request: vi.fn().mockImplementation(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [];
        if (method === "eth_requestAccounts") {
          throw { code: 4001, message: "User rejected the request." };
        }
        throw new Error(`Unexpected ${method}`);
      }),
    };
    const rejected = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });
    expect(rejected).toEqual({
      success: false,
      code: "USER_REJECTED",
      error: "You declined the request in MetaMask.",
    });

    // 2. Code -32002 -> PROVIDER_ERROR instructing user to open MetaMask
    (globalThis as any).ethereum = {
      isMetaMask: true,
      request: vi.fn().mockImplementation(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [];
        if (method === "eth_requestAccounts") {
          throw { code: -32002, message: "Request of type 'wallet_requestPermissions' already pending." };
        }
        throw new Error(`Unexpected ${method}`);
      }),
    };
    const pending = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });
    expect(pending).toEqual({
      success: false,
      code: "PROVIDER_ERROR",
      error: "MetaMask already has a pending request. Open MetaMask to finish or dismiss it, then try again.",
    });

    // 3. Code -32000 or non-4001 error with "denied"/"rejected" -> PROVIDER_ERROR with actual message
    (globalThis as any).ethereum = {
      isMetaMask: true,
      request: vi.fn().mockImplementation(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return ["0x3333333333333333333333333333333333333333"];
        if (method === "personal_sign") {
          throw { code: -32000, message: "Permission denied by RPC" };
        }
        throw new Error(`Unexpected ${method}`);
      }),
    };
    const rpcErr = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthConnect",
      args: { message: "Sign in" },
    });
    expect(rpcErr).toEqual({
      success: false,
      code: "PROVIDER_ERROR",
      error: "MetaMask: Permission denied by RPC",
    });
  });

  it("authorizes via eth_requestAccounts before personal_sign in walletAuthSign and rejects mismatched accounts", async () => {
    const targetAddr = "0x4444444444444444444444444444444444444444";
    const callOrder: string[] = [];
    const request = vi.fn().mockImplementation(async ({ method }: { method: string }) => {
      callOrder.push(method);
      if (method === "eth_accounts") return [];
      if (method === "eth_requestAccounts") return [targetAddr];
      if (method === "personal_sign") return `0x${"dd".repeat(65)}`;
      throw new Error(`Unexpected ${method}`);
    });
    (globalThis as any).ethereum = { isMetaMask: true, request };

    const res = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthSign",
      args: { address: targetAddr, payload: "hello" },
    });

    expect(res).toEqual({
      success: true,
      data: { signatureHex: "dd".repeat(65) },
    });
    expect(callOrder).toEqual(["eth_accounts", "eth_requestAccounts", "personal_sign"]);

    // When eth_requestAccounts still does not include the requested address, fail with ACCOUNT_MISMATCH
    const mismatchRequest = vi.fn().mockImplementation(async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return ["0x5555555555555555555555555555555555555555"];
      if (method === "eth_requestAccounts") return ["0x5555555555555555555555555555555555555555"];
      throw new Error(`Unexpected ${method}`);
    });
    (globalThis as any).ethereum = { isMetaMask: true, request: mismatchRequest };

    const mismatchRes = await handleBridgeRequest({
      provider: "ethereum",
      method: "walletAuthSign",
      args: { address: targetAddr, payload: "hello" },
    });

    expect(mismatchRes).toEqual({
      success: false,
      code: "ACCOUNT_MISMATCH",
      error: expect.stringContaining("MetaMask is not authorized for"),
    });
    expect(mismatchRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "personal_sign" }),
    );
  });
});
