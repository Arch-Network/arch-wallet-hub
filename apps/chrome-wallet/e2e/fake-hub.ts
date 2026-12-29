import { PubkeyUtil, SanitizedMessageUtil, SystemInstruction } from "@arch-network/arch-sdk";
import { computeDisplayHash } from "@arch-network/wallet-hub-sdk";
import * as ecc from "@bitcoinerlab/secp256k1";
import type { BrowserContext, Request, Route } from "@playwright/test";
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";

import { bytesToHex, computeBip322ToSignTaprootSighash, hexToBytes } from "../src/utils/bip322";

bitcoin.initEccLib(ecc);

export const HUB_URL = "https://e2e.arch.network";
const BLOCKHASH = "ab".repeat(32);

/** What an address holds: sats for a Bitcoin address, lamports for an Arch one. */
export type Holdings = Record<string, number>;

export function outputKey(address: string): Uint8Array {
  return bitcoin.address.fromBech32(address).data;
}

export function utxoTxid(address: string): string {
  return bytesToHex(outputKey(address));
}

/** The 64-byte signature inside a one-item BIP-322 witness, base64 encoded. */
function witnessSignature(witness: string): Uint8Array {
  const bytes = new Uint8Array(Buffer.from(witness, "base64"));
  if (bytes.length !== 66 || bytes[0] !== 1 || bytes[1] !== 64) throw new Error("not a one-signature witness");
  return bytes.slice(2);
}

/**
 * A Wallet Hub that enforces sessions and checks every signature against
 * the address it was asked to sign for, as the real one does. It knows no
 * linked wallets to begin with.
 */
export class FakeHub {
  readonly linked = new Set<string>();
  readonly refused: string[] = [];
  readonly transfers: Array<{ externalUserId: string; from: string; to: string; lamports: string }> = [];
  readonly broadcasts: string[] = [];
  /** Signing requests created; each is one approval that got as far as signing. */
  readonly created: string[] = [];
  /** Delays the reply to a submit that already went through. */
  submitReply: Promise<void> = Promise.resolve();
  /** Asset fields added to each address's one UTXO. */
  utxoAssets: Record<string, unknown> = {};
  runeBalances: unknown[] | null = null;
  /** Sats the address summary reports as holding inscriptions or runes. */
  protectedSats = 0;
  private readonly challenges = new Map<string, { externalUserId: string; address: string; message: string }>();
  private readonly tokens = new Map<string, string>();
  private readonly requests = new Map<string, { externalUserId: string; address: string; payloadHex: string; action: any }>();
  private nextId = 0;

  constructor(private readonly holdings: Holdings) {}

  async install(context: BrowserContext): Promise<void> {
    await context.route(`${HUB_URL}/**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace(/^\/v1/, "");
      try {
        if (path.startsWith("/indexer/")) return await this.indexer(route, request, path);
        if (request.method() !== "POST") return await reply(route, {});
        return await this.post(route, request, path, request.postDataJSON());
      } catch (error) {
        return await this.refuse(route, path, 400, String(error));
      }
    });
  }

  private refuse(route: Route, path: string, status: number, message: string): Promise<void> {
    this.refused.push(`${status} ${path}: ${message}`);
    return reply(route, { statusCode: status, error: "Error", message }, status);
  }

  private indexer(route: Route, request: Request, path: string): Promise<void> {
    const held = (address: string) => this.holdings[address] ?? 0;
    const btc = path.match(/\/btc\/address\/([^/]+)(\/utxo)?/);
    if (btc?.[2]) {
      const [, address] = btc;
      const utxo = { txid: utxoTxid(address), vout: 0, value: held(address), status: { confirmed: true }, ...this.utxoAssets };
      return reply(route, utxo.value ? [utxo] : []);
    }
    if (btc && this.runeBalances && path.endsWith("/runes")) {
      return reply(route, { address: btc[1], balances: this.runeBalances });
    }
    if (btc) {
      const value = held(btc[1]);
      return reply(route, {
        chain_stats: { funded_txo_sum: value, spent_txo_sum: 0 },
        spendable_value: value - this.protectedSats,
        protected_value: this.protectedSats,
      });
    }
    if (path.endsWith("/fee-estimates")) return reply(route, { "1": 2, "3": 5, "6": 8 });
    if (path.endsWith("/btc/tx") && request.method() === "POST") {
      const { rawTxHex } = request.postDataJSON();
      this.broadcasts.push(rawTxHex);
      return reply(route, { txid: bitcoin.Transaction.fromHex(rawTxHex).getId() });
    }
    if (path.endsWith("/tokens")) return reply(route, { tokens: [] });
    if (path.includes("/transactions")) return reply(route, { transactions: [] });
    const arch = path.match(/\/arch\/accounts\/([^/]+)$/);
    if (arch) return reply(route, { address: arch[1], lamports_balance: held(arch[1]), transaction_count: 0 });
    return reply(route, {});
  }

  private async post(route: Route, request: Request, path: string, body: any): Promise<void> {
    const link = (user: string, address: string) => `${user}|${address}`;
    const challenge = (address: string) => {
      const challengeId = `challenge-${++this.nextId}`;
      const message = `Arch Wallet Hub\nAddress: ${address}\nNonce: ${challengeId}`;
      this.challenges.set(challengeId, { externalUserId: body.externalUserId, address, message });
      return reply(route, { challengeId, message, expiresAt: inAnHour() });
    };
    const answered = () => {
      const pending = this.challenges.get(body.challengeId);
      if (!pending) throw new Error("Unknown challenge");
      const digest = computeBip322ToSignTaprootSighash({ signerAddress: pending.address, message: pending.message });
      if (!ecc.verifySchnorr(digest, outputKey(pending.address), witnessSignature(body.signature))) {
        throw new Error("Invalid signature");
      }
      return pending;
    };

    switch (path) {
      case "/wallet-links/challenge":
        return challenge(body.address);
      case "/wallet-links/verify": {
        const { externalUserId, address } = answered();
        this.linked.add(link(externalUserId, address));
        return reply(route, { linkedWalletId: "linked" });
      }
      case "/auth/session/external/challenge":
        if (!this.linked.has(link(body.externalUserId, body.address))) {
          return this.refuse(route, path, 400, "No linked wallet found for this user with the given provider and address.");
        }
        return challenge(body.address);
      case "/auth/session/external": {
        const sessionToken = `session-${++this.nextId}`;
        this.tokens.set(sessionToken, answered().externalUserId);
        return reply(route, { sessionToken, expiresAt: inAnHour() });
      }
    }

    if (!path.startsWith("/signing-requests")) return reply(route, {});
    const bearer = request.headers()["authorization"]?.replace(/^Bearer /, "");
    if (!bearer || this.tokens.get(bearer) !== body.externalUserId) {
      return this.refuse(route, path, 401, "Missing or malformed session bearer");
    }
    return path.endsWith("/submit") ? this.submit(route, path, body) : this.createTransfer(route, body);
  }

  private async createTransfer(route: Route, { externalUserId, signer, action }: any): Promise<void> {
    if (signer.kind !== "external") throw new Error(`Unexpected signer ${JSON.stringify(signer)}`);
    if (action.type !== "arch.transfer") throw new Error(`Unexpected action ${action.type}`);
    const address: string = signer.taprootAddress;
    const internalKey = hexToBytes(signer.publicKeyHex).slice(-32);
    const from = bs58.encode(internalKey);
    const message = SanitizedMessageUtil.createSanitizedMessage(
      [SystemInstruction.transfer(internalKey, bs58.decode(action.toAddress), BigInt(action.lamports))],
      internalKey,
      PubkeyUtil.fromHex(BLOCKHASH),
    );
    if (typeof message === "string") throw new Error(message);
    const payloadHex = bytesToHex(
      computeBip322ToSignTaprootSighash({ signerAddress: address, message: SanitizedMessageUtil.hash(message) }),
    );
    const signingRequestId = `request-${++this.nextId}`;
    this.created.push(signingRequestId);
    this.requests.set(signingRequestId, { externalUserId, address, payloadHex, action: { ...action, from } });
    const display = {
      kind: action.type,
      from: { archAccountAddress: from, taprootAddress: address },
      to: { archAccountAddress: action.toAddress },
      lamports: action.lamports,
    };
    return reply(route, {
      signingRequestId,
      status: "pending",
      actionType: action.type,
      payloadToSign: { payloadHex, recentBlockhashHex: BLOCKHASH },
      display,
      displayHash: await computeDisplayHash(display),
      expiresAt: null,
    });
  }

  private async submit(route: Route, path: string, body: any): Promise<void> {
    const signingRequestId = path.split("/")[2];
    const pending = this.requests.get(signingRequestId);
    if (!pending) throw new Error("Unknown signing request");
    const { externalUserId, address, payloadHex, action } = pending;
    if (!ecc.verifySchnorr(hexToBytes(payloadHex), outputKey(address), hexToBytes(body.signature64Hex))) {
      throw new Error("Invalid signature");
    }
    this.transfers.push({ externalUserId, from: action.from, to: action.toAddress, lamports: action.lamports });
    await this.submitReply;
    return reply(route, { signingRequestId, status: "succeeded", result: { txid: "cd".repeat(32) } });
  }
}

function inAnHour(): string {
  return new Date(Date.now() + 3_600_000).toISOString();
}

function reply(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
