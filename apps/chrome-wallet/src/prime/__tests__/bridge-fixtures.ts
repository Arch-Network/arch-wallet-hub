/** Answers of the Arch Prime bridges, in the shape the live services give them. */
import bs58 from "bs58";
import { deriveLocalTaprootAccounts } from "../../crypto/local-derivation";
import { toXOnlyHex } from "../client";
import { hexToBytes } from "../../utils/hex";
import { type ArchMessage, littleEndian, programAddress } from "../arch-message";

export const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
export const SEED_KEYS = deriveLocalTaprootAccounts(MNEMONIC);
export const USER_HEX = toXOnlyHex(SEED_KEYS.mainnet.publicKeyHex)!;
export const USER = hexToBytes(USER_HEX);

export const PROGRAM = "9zvxchMMyBKYzmt4JTeGNFuU9SANUWU1v2UMU9pAkE5n";
export const MINT = "78s6DsmwRnCYiQDvAKbJoeAbGDa68zifa1cgqTb4tBbM";
const ADMIN = "8gxdp6MFVdjV6s3yGcKB1fk3xjzn6g1ofbCVUsY99wwW";
export const AUSD_MINT = "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4";
export const AUSD_PROGRAM = "d14535a471647c7246c9ff0d79097ebef3f914b9dce2bf6cee428893b2b5c98b";
const TOKEN = "TokenT4em53UrV4gSvZ3nCS2mZeHaqTLapwt6iZt6Mk";
const ATA_PROGRAM = [
  140, 151, 35, 17, 132, 146, 123, 119, 181, 241, 128, 17, 143, 204, 104, 52,
  20, 183, 124, 82, 30, 90, 119, 8, 28, 247, 29, 95, 96, 106, 83, 132,
];
const COMPUTE_BUDGET = [
  3, 6, 70, 111, 229, 33, 23, 50, 255, 236, 173, 186, 114, 195, 155, 231,
  188, 140, 229, 187, 197, 247, 18, 107, 44, 67, 155, 58, 64, 0, 0, 0,
];

const key = (base58: string) => bs58.decode(base58);
const text = (value: string) => new TextEncoder().encode(value);
const pda = (...seeds: ArrayLike<number>[]) => programAddress(seeds, key(PROGRAM));
const ata = (owner: Uint8Array) => programAddress([owner, key(TOKEN), key(MINT)], Uint8Array.from(ATA_PROGRAM));

export const CONFIG = pda(text("bridge"), key(MINT), key(ADMIN));
export const CUSTODY = pda(text("custody"), CONFIG);
export const escrowOf = (user: Uint8Array) => pda(text("escrow"), CONFIG, user);
export const vaultOf = (user: Uint8Array) => pda(text("deposit-vault"), CONFIG, user);
export const abtcAccountOf = ata;

/** Laid out like the live builder's answer: signer, writable accounts, then the read-only ones. */
export function withdrawalBuild(user: Uint8Array, nonce: number, amountSats: number, script: Uint8Array) {
  const escrow = escrowOf(user);
  const record = pda(text("withdrawal"), CONFIG, user, littleEndian(nonce, 8));
  const keys = [
    user, ata(user), CONFIG, escrow, ata(escrow), record,
    new Uint8Array(32), Uint8Array.from(COMPUTE_BUDGET), key(MINT), key(TOKEN), key(PROGRAM), CUSTODY, Uint8Array.from(ATA_PROGRAM),
  ];
  const message: ArchMessage = {
    header: { num_required_signatures: 1, num_readonly_signed_accounts: 0, num_readonly_unsigned_accounts: 7 },
    account_keys: keys.map((k) => Array.from(k)),
    recent_blockhash: Array(32).fill(7),
    instructions: [
      { program_id_index: 7, accounts: [], data: [0, 0, 0, 0, 0, 0, 4, 0] },
      { program_id_index: 7, accounts: [], data: [1, 0, 0, 0, 192, 92, 21, 0] },
      {
        program_id_index: 10,
        accounts: [0, 2, 8, 1, 3, 4, 5, 6, 9, 12, 11],
        data: [2, 0, ...littleEndian(nonce, 8), ...littleEndian(amountSats, 8), ...littleEndian(script.length, 4), ...script],
      },
    ],
  };
  return { message, unsigned: true, quote_is_commitment: false, execution_held: false };
}

export function configAccountData({ paused = [0, 0] } = {}): number[] {
  const data = new Array<number>(904).fill(0);
  text("BRIDGECF").forEach((b, i) => (data[i] = b));
  [1000, 10_000, 12_000, 200_000_000, 12_000, 200_000_000].forEach((value, i) =>
    data.splice(651 + i * 8, 8, ...littleEndian(value, 8)),
  );
  data.splice(703, 2, ...paused);
  return data;
}

export function escrowAccountData(nonce: number): number[] {
  const data = new Array<number>(82).fill(0);
  text("ESCROW00").forEach((b, i) => (data[i] = b));
  data.splice(74, 8, ...littleEndian(nonce, 8));
  return data;
}

export function tokenAccountData(amount: number): number[] {
  const data = new Array<number>(165).fill(0);
  data.splice(64, 8, ...littleEndian(amount, 8));
  return data;
}

export const READYZ = {
  ready: true,
  holds: [],
  automatic_customer_payout_fee_sats: "500",
  current: { mint: MINT, paused: { deposits: false, withdrawals: false, merges: false, reserves: false }, low_liquidity: false },
};

const usdcRoute = (route_id: number, source_asset: string) => ({
  route_id,
  receipt_mint: AUSD_MINT,
  source_asset,
  source_decimals: 6,
  minimum_deposit: "10000000",
  minimum_withdrawal: "10000000",
  withdrawal_fee: "100000",
});

export const AUSD_CONFIG = {
  arch: { network: "mainnet", program_id: AUSD_PROGRAM },
  receipt_assets: [{ mint: AUSD_MINT, decimals: 6, destinations: ["wallet", "lend", "perps"] }],
  routes: [
    usdcRoute(1, "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"),
    usdcRoute(19, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  ],
  pauses: { deposits_paused: false, withdrawals_paused: false },
};

export function challengeText(publicKeyHex: string, issuedAt = Math.floor(Date.now() / 1000)): string {
  return [
    "aUSD Bridge Authentication",
    "Version: 1",
    "Audience: ausd-user-api",
    "Network: mainnet",
    `Program ID: ${AUSD_PROGRAM}`,
    `Arch Public Key: ${publicKeyHex}`,
    `Nonce: ${"ab".repeat(32)}`,
    `Issued At: ${issuedAt}`,
    `Expires At: ${issuedAt + 300}`,
  ].join("\n");
}
