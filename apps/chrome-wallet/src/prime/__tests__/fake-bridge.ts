/** `fetch` as the service worker sees it: the Prime API, the Arch RPC, and the Wallet Hub's Bitcoin data. */
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";
import { vi } from "vitest";
import { bytesToHex, hexToBytes } from "../../utils/hex";
import {
  abtcAccountOf, AUSD_CONFIG, challengeText, CONFIG, configAccountData, escrowAccountData, escrowOf, PROGRAM, READYZ,
  SEED_KEYS, tokenAccountData, USER, USER_HEX, vaultOf, withdrawalBuild,
} from "./bridge-fixtures";

export const VAULT_ADDRESS = bitcoin.payments.p2wpkh({ hash: new Uint8Array(20).fill(7) }).address!;
export const TOKEN = "ausd-session-token";

type Handler = (body: any, init: RequestInit) => unknown;

/** Overrides are keyed by the end of the URL and win over the defaults. */
export function fakeBridge(overrides: Record<string, Handler> = {}) {
  const accounts = new Map<string, number[]>([
    [String(CONFIG), configAccountData()],
    [String(escrowOf(USER)), escrowAccountData(3)],
    [String(abtcAccountOf(USER)), tokenAccountData(50_000)],
  ]);
  const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  const user = bs58.encode(USER);
  const missing = { jsonrpc: "2.0", id: 1, error: { code: 404, message: "account is not in database" } };

  const handlers: Record<string, Handler> = {
    "/deposit/readyz": () => READYZ,
    "/v1/watches": () => ({
      beneficiary: user, address: VAULT_ADDRESS, registered: true, execution_held: false, route: { destination: "wallet" },
    }),
    "/v1/withdrawals/build": (body) =>
      withdrawalBuild(USER, Number(body.nonce), Number(body.amount_sats), hexToBytes(body.destination_script_hex)),
    "/v1/withdrawals/admit": () => ({}),
    "/v1/withdrawals/track": () => ({}),
    [`/v1/history/${user}?limit=50`]: () => ({
      items: [{ kind: "withdrawal", nonce: "3", observation: { state: "Completed", payout_txid: "cd".repeat(32) } }],
    }),
    "rpc.mainnet.arch.network": ({ method, params }) => {
      if (method === "get_account_address") return { result: String(params) === String(vaultOf(USER)) ? VAULT_ADDRESS : "bc1qother" };
      const data = accounts.get(String(params));
      return data ? { result: { owner: Array.from(bs58.decode(PROGRAM)), data } } : missing;
    },
    "/ausd-bridge/config": () => AUSD_CONFIG,
    "/auth/challenges": () => ({ challenge_token: "challenge", message: challengeText(USER_HEX) }),
    "/auth/sessions": () => ({
      token_type: "Bearer", access_token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }),
    "/ausd-bridge/deposit/1": (body) => ({ route_id: 1, destination: body.destination, address: "ab".repeat(20) }),
    "/deposits?route_id=1&limit=20": () => ({ items: [] }),
    "/utxo": () => [{ txid: "11".repeat(32), vout: 0, value: 100_000, status: { confirmed: true } }],
    [`/btc/address/${SEED_KEYS.mainnet.btcAddress}`]: () => ({ spendable_value: 100_000, protected_value: 0 }),
    "/fee-estimates": () => ({ "1": 2, "3": 5, "6": 8 }),
    "/btc/tx": ({ rawTxHex }) => ({ txid: bitcoin.Transaction.fromHex(rawTxHex).getId() }),
    ...overrides,
  };

  const fetchMock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, body, headers: Object.fromEntries(new Headers(init.headers)) });
    const strayPath = url.startsWith("https://app.arch.network/") && !url.startsWith("https://app.arch.network/api/");
    const match = !strayPath && Object.keys(handlers).reverse().find((end) => url.replace(/\/$/, "").endsWith(end));
    const answer = match ? await handlers[match]!(body, init) : Response.json({}, { status: 404 });
    return answer instanceof Response ? answer : Response.json(answer);
  });
  vi.stubGlobal("fetch", fetchMock);
  const sentTo = (end: string) => calls.filter((c) => c.url.endsWith(end));
  return { calls, sentTo, accounts, handlers };
}

export const failure = (status: number, body: object) => () => Response.json(body, { status });
export const outputKeyHex = bytesToHex(bitcoin.address.fromBech32(SEED_KEYS.mainnet.btcAddress).data);
