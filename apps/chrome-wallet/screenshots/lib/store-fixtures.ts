// The mainnet wallet shown in the Chrome Web Store screenshots. Balances are
// the sum of the history below, so Home, Send and Activity agree. Addresses
// are valid encodings of throwaway keys and transaction ids are hashes of
// labels; none of them exists on a chain.
import { createHash } from "node:crypto";
import bs58 from "bs58";

import type { FixtureResponse } from "./fixtures";
import { FIXTURE_ACCOUNTS } from "./fixtures";

const BTC_ADDRESS = "bc1pet7ep3czdu9k4wvdlz2fp5p8x2yp7t6ttyqg2c6cmh0lgeuu9lasmp9hsg";
const BTC_PAYER = "bc1pjvtc2mkj9vmfneuj7w9dsqle70a040ms5tyfswhhz4vjyskznj5ql45vlj";
const BTC_PAYEE = "bc1paecncecu260mkwvsr63lw5v4s496v9gfn2en56hv4f0d2w2j97fsmfm28s";

export const STORE_ACCOUNT = {
  ...FIXTURE_ACCOUNTS["native-passkey"],
  id: "store-wallet",
  label: "Main",
  btcAddress: BTC_ADDRESS,
};

const ARCH_ADDRESS = String(FIXTURE_ACCOUNTS["native-passkey"].archAddress);
export const STORE_ARCH_RECIPIENT = String(FIXTURE_ACCOUNTS.watch.archAddress);
export const STORE_ARCH_SEND_AMOUNT = "250";

const ARCH = 1_000_000_000;
const ARCH_BALANCE = 1_250 * ARCH;

const hash = (label: string): Buffer => createHash("sha256").update(label).digest();
const txid = (label: string): string => hash(label).toString("hex");
const account = (label: string): string => bs58.encode(hash(label));
const iso = (day: string): string => `2026-${day}:00Z`;
const seconds = (day: string): number => Date.parse(iso(day)) / 1000;

interface StoreToken {
  mintHex: string;
  decimals: number;
  rawAmount: number;
  tokenAccount: string;
  received: { txid: string; day: string };
}

const TOKENS: StoreToken[] = [
  {
    // Arch USD
    mintHex: "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4",
    decimals: 6,
    rawAmount: 5_000_000_000,
    tokenAccount: account("ausd-token-account"),
    received: { txid: txid("ausd-in"), day: "12-21T16:40" },
  },
  {
    // Arch Bitcoin
    mintHex: "5b29d2ff08829791698237a6d056ec9fab29187072819b7bf7a43e431f027f18",
    decimals: 8,
    rawAmount: 5_000_000,
    tokenAccount: account("abtc-token-account"),
    received: { txid: txid("abtc-in"), day: "11-27T10:05" },
  },
];

const mintAddress = (token: StoreToken): string => bs58.encode(Buffer.from(token.mintHex, "hex"));

const ARCH_TXS = [
  { txid: txid("arch-out"), day: "12-18T14:12", source: ARCH_ADDRESS, destination: STORE_ARCH_RECIPIENT, lamports: 250 * ARCH },
  { txid: txid("arch-in"), day: "12-08T09:30", source: account("arch-payer"), destination: ARCH_ADDRESS, lamports: 1_500 * ARCH },
];

function btcTx(
  label: string,
  day: string,
  from: { address: string; value: number },
  outputs: Array<{ address: string; value: number }>,
) {
  const value = (sats: number, address: string) => ({ scriptpubkey_address: address, value: sats });
  return {
    txid: txid(label),
    status: { confirmed: true, block_time: seconds(day) },
    vin: [{ txid: txid(`${label}-prevout`), vout: 0, prevout: value(from.value, from.address) }],
    vout: outputs.map((o) => value(o.value, o.address)),
  };
}

const BTC_TXS = [
  btcTx("btc-in-2", "12-15T11:48", { address: BTC_PAYER, value: 16_010_000 }, [
    { address: BTC_ADDRESS, value: 16_000_000 },
  ]),
  btcTx("btc-out", "12-11T17:22", { address: BTC_ADDRESS, value: 10_000_000 }, [
    { address: BTC_PAYEE, value: 1_148_000 },
    { address: BTC_ADDRESS, value: 8_850_000 },
  ]),
  btcTx("btc-in-1", "12-02T08:15", { address: BTC_PAYER, value: 10_005_000 }, [
    { address: BTC_ADDRESS, value: 10_000_000 },
  ]),
];

const BTC_BALANCE = 24_850_000;

const ok = (body: unknown): FixtureResponse => ({ status: 200, body });
const notFound: FixtureResponse = { status: 404, body: { message: "not found" } };

function btcResponse(sub: string): FixtureResponse {
  if (sub === "") {
    return ok({
      address: BTC_ADDRESS,
      chain_stats: { funded_txo_sum: BTC_BALANCE, spent_txo_sum: 0 },
      mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
      spendable_value: BTC_BALANCE,
      protected_value: 0,
    });
  }
  if (sub === "/txs") return ok(BTC_TXS);
  if (sub === "/utxo") {
    return ok([{ txid: txid("btc-utxo"), vout: 0, value: BTC_BALANCE, status: { confirmed: true } }]);
  }
  if (sub === "/runes") return ok({ balances: [] });
  if (sub === "/rune-transactions") return ok({ transactions: [], next_cursor: null });
  if (sub === "/inscriptions") return ok({ inscriptions: [], next_cursor: null });
  return notFound;
}

function archAccountResponse(address: string, sub: string): FixtureResponse {
  const held = TOKENS.find((t) => t.tokenAccount === address);
  if (sub === "/tokens") {
    return ok({
      tokens: address === ARCH_ADDRESS
        ? TOKENS.map((t) => ({
            mint_address: mintAddress(t),
            amount: String(t.rawAmount),
            decimals: t.decimals,
            token_account_address: t.tokenAccount,
          }))
        : [],
    });
  }
  if (sub.startsWith("/transactions")) {
    const rows = held
      ? [{
          txid: held.received.txid,
          status: "processed",
          created_at: iso(held.received.day),
          instructions: ["Token: Transfer"],
          token_transfer: {
            source_account: account("token-payer"),
            destination_account: held.tokenAccount,
            destination_owner: ARCH_ADDRESS,
            amount: String(held.rawAmount),
            decimals: held.decimals,
            mint: mintAddress(held),
          },
        }]
      : ARCH_TXS.map((t) => ({
          txid: t.txid,
          status: "processed",
          created_at: iso(t.day),
          instructions: ["System: Transfer"],
        }));
    return ok({ transactions: rows, total_count: rows.length, next_cursor: null });
  }
  return ok({ address, lamports_balance: address === ARCH_ADDRESS ? ARCH_BALANCE : 0, transaction_count: 2 });
}

function archTransactionResponse(id: string, sub: string): FixtureResponse {
  const transfer = ARCH_TXS.find((t) => t.txid === id);
  if (sub !== "" || !transfer) return ok({});
  const { source, destination, lamports } = transfer;
  return ok({
    instructions: [{ action: "System: Transfer", decoded: { source, destination, lamports } }],
  });
}

/** Answer a Hub indexer request with the store wallet's data. */
export function storeResponse(pathname: string, rpcMethod?: string): FixtureResponse {
  if (rpcMethod === "read_account_info") return ok({ lamports: ARCH_BALANCE });

  const btc = pathname.match(/\/btc\/address\/[^/]+(\/.*)?$/);
  if (btc) return btcResponse(btc[1] ?? "");

  const arch = pathname.match(/\/arch\/accounts\/([^/]+)(\/.*)?$/);
  if (arch) return archAccountResponse(decodeURIComponent(arch[1]), arch[2] ?? "");

  const tx = pathname.match(/\/arch\/transactions\/([^/]+)(\/.*)?$/);
  if (tx) return archTransactionResponse(decodeURIComponent(tx[1]), tx[2] ?? "");

  if (pathname.endsWith("/btc/fee-estimates")) return ok({ "1": 8, "3": 5, "6": 3 });
  return ok({});
}
