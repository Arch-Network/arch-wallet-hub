/**
 * External-wallet-based (SIWE / SIWS) Turnkey session bootstrap.
 *
 * The user's Turnkey sub-org root user has an Ethereum (secp256k1) or Solana
 * (ed25519) wallet public key registered as a Turnkey API key. To open an
 * IndexedDB signing session, we stamp one `ACTIVITY_TYPE_STAMP_LOGIN` request
 * with the external wallet, registering the freshly-minted IndexedDB P-256
 * public key for `expirationSeconds`.
 */
import type { WalletAccount } from "../state/types";
import { TURNKEY_API_BASE_URL } from "./constants";
import type { SessionBootstrap } from "./types";
import {
  buildTurnkeyWalletStamp,
  signWalletAuthPayload,
  type WalletAuthChain,
} from "../wallets/wallet-auth";

export interface WalletBootstrapDeps {
  signPayload?: (
    chain: WalletAuthChain,
    address: string,
    payload: string,
  ) => Promise<string>;
  fetchImpl?: typeof fetch;
}

export class WalletBootstrap implements SessionBootstrap {
  readonly id = "wallet";
  private readonly signPayload: NonNullable<WalletBootstrapDeps["signPayload"]>;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: WalletBootstrapDeps = {}) {
    this.signPayload = deps.signPayload ?? signWalletAuthPayload;
    this.fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  async register(args: {
    account: WalletAccount;
    publicKeyHex: string;
    expirationSeconds: number;
  }): Promise<void> {
    const { account, publicKeyHex, expirationSeconds } = args;
    const chain = account.authWalletChain;
    const address = account.authWalletAddress;
    const authPublicKey = account.authWalletPublicKey;

    if (!chain || !address || !authPublicKey) {
      throw new Error(
        `Wallet "${account.label}" is missing external wallet auth metadata (chain, address, or public key).`,
      );
    }

    const body = JSON.stringify({
      type: "ACTIVITY_TYPE_STAMP_LOGIN",
      timestampMs: Date.now().toString(),
      organizationId: account.organizationId,
      parameters: {
        publicKey: publicKeyHex,
        expirationSeconds: String(expirationSeconds),
      },
    });

    const signatureHex = await this.signPayload(chain, address, body);
    const stamp = buildTurnkeyWalletStamp({
      chain,
      publicKeyHex: authPublicKey,
      signatureHex,
    });

    const res = await this.fetchImpl(
      `${TURNKEY_API_BASE_URL}/public/v1/submit/stamp_login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Stamp": stamp,
        },
        body,
      },
    );

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Turnkey wallet stamp_login failed (${res.status}): ${text || res.statusText}`,
      );
    }
  }
}

export const walletBootstrap = new WalletBootstrap();
