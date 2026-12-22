/**
 * Client for the aUSD bridge (`/api/ausd-bridge`). Service worker only.
 *
 * Deposits only: the bridge has no endpoint that builds a withdrawal, and
 * its instruction format isn't published.
 */
import bs58 from "bs58";
import { bytesToHex } from "../utils/hex";
import { bridgeFetch, bridgeJson, replyError, requireSats, requireThat } from "./bridge-http";
import {
  type AusdBridgeStatus,
  type AusdDepositItem,
  type AusdDestination,
  type AusdRoute,
  FundingError,
} from "./funding-types";

const BASE = "/ausd-bridge";
const PROGRAM_ID = "d14535a471647c7246c9ff0d79097ebef3f914b9dce2bf6cee428893b2b5c98b";
const AUSD_MINT = "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4";
const SESSION_SLACK_MS = 30_000;
const PHASES = ["observed", "source_confirmed", "source_finalized", "minted"];

const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * Native USDC on each network, by route. A route the bridge points at any
 * other token is left out, so the wallet never asks for the wrong one.
 */
const USDC_BY_ROUTE: Record<number, string> = {
  1: "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  2: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  19: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${SOLANA_USDC}`,
  20: "eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831",
};

export async function readAusdStatus(): Promise<AusdBridgeStatus> {
  const config = await bridgeJson(`${BASE}/config`);
  const receipt = config.receipt_assets?.find?.((asset: any) => asset?.mint === AUSD_MINT);
  requireThat(
    config.arch?.network === "mainnet" &&
      config.arch.program_id === PROGRAM_ID &&
      Array.isArray(config.routes) &&
      Number.isInteger(receipt?.decimals) &&
      Array.isArray(receipt.destinations),
    null,
  );
  const routes = config.routes
    .filter((r: any) => r?.receipt_mint === AUSD_MINT && USDC_BY_ROUTE[r.route_id] === r.source_asset)
    .map(
      (r: any): AusdRoute => ({
        routeId: r.route_id,
        sourceNetwork: r.source_asset.split("/")[0],
        minimumDeposit: String(requireSats(r.minimum_deposit)),
        minimumWithdrawal: String(requireSats(r.minimum_withdrawal)),
        withdrawalFee: String(requireSats(r.withdrawal_fee)),
        decimals: requireThat(Number.isInteger(r.source_decimals), r.source_decimals),
        destinations: (["wallet", "perps", "lend"] as const).filter((d) => receipt.destinations.includes(d)),
      }),
    );
  return {
    depositsPaused: config.pauses?.deposits_paused !== false,
    withdrawalsPaused: config.pauses?.withdrawals_paused !== false,
    routes,
  };
}

/** Throws unless the text is a sign-in to this bridge, by this account, for five minutes from now. */
export function checkChallenge(message: unknown, publicKeyHex: string, now: number): string {
  const text = String(message);
  const [nonce, issued, expires] =
    /\nNonce: ([0-9a-f]{64})\nIssued At: (\d{10})\nExpires At: (\d{10})$/.exec(text)?.slice(1) ?? [];
  const expected = [
    "aUSD Bridge Authentication",
    "Version: 1",
    "Audience: ausd-user-api",
    "Network: mainnet",
    `Program ID: ${PROGRAM_ID}`,
    `Arch Public Key: ${publicKeyHex}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issued}`,
    `Expires At: ${expires}`,
  ].join("\n");
  const nowSeconds = now / 1000;
  return requireThat(
    text === expected && Number(expires) - Number(issued) === 300 && Number(expires) > nowSeconds - 60 && Number(issued) < nowSeconds + 60,
    text,
  );
}

function isSolanaAddress(address: string): boolean {
  const bytes = bs58.decodeUnsafe(address);
  return bytes?.length === 32 && bytes.some(Boolean);
}

export interface AusdUser {
  accountId: string;
  /** x-only, lowercase. */
  publicKeyHex: string;
}

/** The bridge session. Its token lives in this object and nowhere else. */
export class AusdSession {
  private session: { user: AusdUser; token: string; expiresAt: number } | null = null;
  /** Bumped by every wipe, so a sign-in that was under way can't bring a session back. */
  private epoch = 0;
  private signingIn: AusdUser | null = null;

  wipe(): void {
    this.epoch++;
    this.session = null;
  }

  /** Wipe a session, or a sign-in under way, that isn't `accountId`'s. */
  keepOnlyFor(accountId: string | null): void {
    const user = this.session?.user ?? this.signingIn;
    if (user && user.accountId !== accountId) this.wipe();
  }

  private token(user: AusdUser): string {
    const live =
      this.session?.user.accountId === user.accountId &&
      this.session.user.publicKeyHex === user.publicKeyHex &&
      this.session.expiresAt - SESSION_SLACK_MS > Date.now();
    if (!live) {
      this.session = null;
      throw new FundingError("signin_required");
    }
    return this.session!.token;
  }

  async signIn(user: AusdUser, sign: (text: string) => Promise<Uint8Array>): Promise<void> {
    try {
      this.token(user);
      return;
    } catch {
      /* no live session yet */
    }
    this.signingIn = user;
    try {
      await this.openSession(user, sign);
    } finally {
      this.signingIn = null;
    }
  }

  private async openSession(user: AusdUser, sign: (text: string) => Promise<Uint8Array>): Promise<void> {
    const epoch = this.epoch;
    const challenge = await bridgeJson(`${BASE}/auth/challenges`, { body: { arch_pubkey: user.publicKeyHex } });
    const text = checkChallenge(challenge.message, user.publicKeyHex, Date.now());
    const challengeToken = requireThat(typeof challenge.challenge_token === "string", challenge.challenge_token);
    const signature = bytesToHex(await sign(text));
    if (epoch !== this.epoch) throw new FundingError("locked");
    const session = await bridgeJson(`${BASE}/auth/sessions`, { body: { challenge_token: challengeToken, signature } });
    const expiresAt = Date.parse(session.expires_at);
    requireThat(
      session.token_type === "Bearer" && /^[\w.-]+$/.test(String(session.access_token)) && Number.isFinite(expiresAt),
      null,
    );
    if (epoch !== this.epoch) throw new FundingError("locked");
    this.session = { user, token: session.access_token, expiresAt };
  }

  /** A signed-in request. A refused token is forgotten. */
  private async request(user: AusdUser, path: string, body?: unknown): Promise<any> {
    const token = this.token(user);
    const reply = await bridgeFetch(`${BASE}${path}`, { token, body, timeoutMs: 60_000 }).catch(() => {
      throw new FundingError("unavailable");
    });
    if (reply.status === 401) {
      this.session = null;
      throw new FundingError("signin_required");
    }
    if (reply.status < 200 || reply.status >= 300) throw replyError(reply);
    return requireThat(reply.body !== null && typeof reply.body === "object", reply.body);
  }

  async depositAddress(user: AusdUser, route: AusdRoute, destination: AusdDestination): Promise<string> {
    const answer = await this.request(user, `/deposit/${route.routeId}`, { destination });
    const address = String(answer.address);
    const solana = route.sourceNetwork.startsWith("solana:");
    requireThat(
      answer.route_id === route.routeId &&
        answer.destination === destination &&
        (solana
          ? isSolanaAddress(address)
          : /^[0-9a-f]{40}$/.test(address) && !/^0+$/.test(address)),
      null,
    );
    return solana ? address : `0x${address}`;
  }

  async deposits(user: AusdUser, routeId: number): Promise<AusdDepositItem[]> {
    const answer = await this.request(user, `/deposits?route_id=${routeId}&limit=20`);
    return requireThat(Array.isArray(answer.items), answer.items)
      .filter((item: any) => item?.receipt_mint === AUSD_MINT && item.recipient === user.publicKeyHex)
      .map(
        (item: any): AusdDepositItem => ({
          creditId: String(item.credit_id),
          phase: requireThat(PHASES.includes(item.phase), item.phase),
          amount: String(requireSats(item.receipt_amount)),
          destination: item.delivery?.perps ? "perps" : item.delivery?.lend ? "lend" : "wallet",
          needsAttention: item.work?.attention_code != null,
        }),
      );
  }
}
