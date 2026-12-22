import * as ecc from "@bitcoinerlab/secp256k1";
import type { BrowserContext } from "@playwright/test";
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";

import { archMessageHashHex, bip322TaprootDigest } from "../src/prime/arch-message";
import {
  abtcAccountOf, AUSD_CONFIG, challengeText, CONFIG, configAccountData, escrowAccountData, escrowOf, PROGRAM, READYZ,
  SEED_KEYS, tokenAccountData, USER, USER_HEX, vaultOf, withdrawalBuild,
} from "../src/prime/__tests__/bridge-fixtures";
import { hexToBytes } from "../src/utils/hex";
import { outputKey } from "./fake-hub";

export const ADDRESS = SEED_KEYS.mainnet.btcAddress;
export const VAULT_ADDRESS = bitcoin.payments.p2wpkh({ hash: new Uint8Array(20).fill(7) }).address!;
export const AUSD_ADDRESS = `0x${"ab".repeat(20)}`;
export const AUSD_TOKEN = "e2e-ausd-session";
export const PAYOUT_TXID = "cd".repeat(32);
const NONCE = 3;
const ORIGINS = ["https://app.arch.network/api", "https://rpc.mainnet.arch.network"];

/**
 * Arch Prime's bridges and the Arch RPC for one wallet. Checks each
 * signature against the wallet's address, as the real ones do.
 */
export class FakePrime {
  readonly calls: string[] = [];
  readonly admitted: Array<{ amountSats: number; scriptHex: string }> = [];
  /** Requests that carried the aUSD session token. */
  readonly signedIn: string[] = [];
  depositsPaused = false;
  /** Delays the answer to an admitted withdrawal. */
  admitReply: Promise<void> = Promise.resolve();
  /** Answers these paths with a status and body instead. */
  readonly failures: Record<string, [number, object]> = {};

  async install(context: BrowserContext): Promise<void> {
    await context.route(
      (url) => ORIGINS.some((origin) => url.href.startsWith(origin)),
      async (route) => {
        const request = route.request();
        const path = request.url().replace(ORIGINS[0]!, "").replace(ORIGINS[1]!, "rpc");
        this.calls.push(path);
        if (request.headers()["authorization"] === `Bearer ${AUSD_TOKEN}`) this.signedIn.push(path);
        const [status, body] = this.failures[path] ?? (await this.answer(path, request.postDataJSON()));
        await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      },
    );
  }

  /** The last sign-in message handed out; it has the time in it. */
  private challenge = "";

  private signed(text: string, signature: Uint8Array): boolean {
    return ecc.verifySchnorr(bip322TaprootDigest(ADDRESS, text), outputKey(ADDRESS), signature);
  }

  private async answer(path: string, body: any): Promise<[number, object]> {
    const user = bs58.encode(USER);
    const paused = { ...READYZ.current.paused, deposits: this.depositsPaused };
    const [endpoint] = path.split("?");
    switch (endpoint) {
      case "rpc/":
        return [200, this.rpc(body)];
      case "/perps/v1/info":
        return [200, { collateral_decimals: 6, network: "mainnet" }];
      case "/perps/v2/markets":
        return [200, []];
      case "/perps/v1/account":
        return [422, { error: "unknown_account", message: "the account does not exist on chain" }];
      case "/deposit/readyz":
        return [200, { ...READYZ, current: { ...READYZ.current, paused } }];
      case "/deposit/v1/watches":
        return [200, {
          beneficiary: user, address: VAULT_ADDRESS, registered: true, execution_held: false, route: { destination: "wallet" },
        }];
      case "/deposit/v1/withdrawals/build":
        return [200, withdrawalBuild(USER, Number(body.nonce), Number(body.amount_sats), hexToBytes(body.destination_script_hex))];
      case "/deposit/v1/withdrawals/admit": {
        const { message, signatures } = body.signed;
        if (!this.signed(archMessageHashHex(message), Uint8Array.from(signatures[0]))) return [400, { error: "bad_signature" }];
        this.admitted.push({ amountSats: Number(body.amount_sats), scriptHex: body.destination_script_hex });
        await this.admitReply;
        return [200, {}];
      }
      case "/deposit/v1/withdrawals/track":
        return [200, {}];
      case `/deposit/v1/history/${user}`:
        return [200, { complete: true, items: this.admitted.map(({ amountSats }) => ({
          kind: "withdrawal", nonce: String(NONCE), gross_amount_sats: String(amountSats),
          observation: { state: "completed", payout_txid: PAYOUT_TXID },
        })) }];
      case "/ausd-bridge/config":
        return [200, AUSD_CONFIG];
      case "/ausd-bridge/auth/challenges":
        this.challenge = challengeText(USER_HEX);
        return [200, { challenge_token: "challenge", message: this.challenge }];
      case "/ausd-bridge/auth/sessions":
        if (!this.signed(this.challenge, hexToBytes(body.signature))) return [401, { error: "bad_signature" }];
        return [200, { token_type: "Bearer", access_token: AUSD_TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
      case "/ausd-bridge/deposit/1":
        return [200, { route_id: 1, destination: body.destination, address: AUSD_ADDRESS.slice(2) }];
      case "/ausd-bridge/deposits":
        return [200, { items: [] }];
      default:
        return [404, { error: "not_found" }];
    }
  }

  private rpc({ method, params }: { method: string; params: number[] }): object {
    const key = String(params);
    if (method === "get_account_address") return { result: key === String(vaultOf(USER)) ? VAULT_ADDRESS : "bc1qother" };
    const accounts: Record<string, number[]> = {
      [String(CONFIG)]: configAccountData(),
      [String(escrowOf(USER))]: escrowAccountData(NONCE),
      [String(abtcAccountOf(USER))]: tokenAccountData(5_000_000),
    };
    const data = accounts[key];
    return data
      ? { result: { owner: Array.from(bs58.decode(PROGRAM)), data } }
      : { error: { code: 404, message: "account is not in database" } };
  }
}
