/** Shared by the readers of Arch transaction steps: byte reading, amounts and the shape of a step. */
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, PubkeyUtil, TOKEN_PROGRAM_ID } from "@arch-network/arch-sdk";
import bs58 from "bs58";
import type { NetworkId } from "../state/types";
import { ARCH_DECIMALS, formatBaseUnits } from "./amount-display";
import { lookupKnownToken } from "./known-tokens";

export interface PreviewAmount {
  /** Exact amount, grouped. With `open`, words for an amount the transaction doesn't state. */
  text: string;
  units: bigint;
  decimals: number;
  /** Absent when the wallet doesn't know the token. */
  symbol?: string;
  /** The token's decimals aren't known, so `text` is in base units. */
  raw?: boolean;
  /** The known token's mint, or "ARCH". Two mints can share a symbol, so amounts are only added up by this. */
  asset?: string;
  /** The program accepts more than this (`min`) or takes less than this (`max`). */
  bound?: "min" | "max";
  open?: boolean;
  /** It may not come in this transaction, but in another one. */
  later?: "later" | "now or later";
}

/** One amount crossing the edge of this account's balances. `debt` is owed afterwards. */
export interface Flow {
  way: "out" | "in" | "debt";
  amount: PreviewAmount;
}

export interface PreviewStep {
  title: string;
  /**
   * `out` leaves this account, `in` reaches it, `danger` gives control of it
   * or its funds to someone else, `unread` is a step the wallet can't read.
   */
  tone: "out" | "in" | "neutral" | "danger" | "unread";
  amount?: PreviewAmount;
  /** What the same step gives back for `amount`. */
  gets?: PreviewAmount;
  /** What the step adds to the totals, when that isn't just `amount` by its tone. */
  flows?: Flow[];
  rows: { label: string; address: string }[];
  note?: string;
}

/** Read, and nothing about it matters to the person signing. */
export const HOUSEKEEPING = "housekeeping";
/** Null when the step isn't one of the shapes read. */
export type ReadResult = PreviewStep | typeof HOUSEKEEPING | null;

export const SYSTEM_PROGRAM = bs58.encode(new Uint8Array(32));
export const TOKEN_PROGRAM = bs58.encode(TOKEN_PROGRAM_ID);
export const ATA_PROGRAM = bs58.encode(ASSOCIATED_TOKEN_PROGRAM_ID);
export const COMPUTE_BUDGET_PROGRAM = bs58.encode(COMPUTE_BUDGET_PROGRAM_ID);

/** Reads little-endian fields and refuses to run past the end. */
export class Reader {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  take(length: number): Uint8Array {
    if (this.at + length > this.bytes.length) throw new Error("The transaction is cut short.");
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  uint(size: number): bigint {
    return this.take(size).reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
  }
  /** A 32-bit item count. Every item is at least a byte, so a larger one is a lie. */
  count(): number {
    const n = Number(this.uint(4));
    if (n > this.bytes.length - this.at) throw new Error("The transaction is cut short.");
    return n;
  }
  /** Borsh `bool`: any other byte is refused by the programs too. */
  bool(): boolean {
    const byte = this.u8();
    if (byte > 1) throw new Error("Not a yes or no.");
    return byte === 1;
  }
  key(): string {
    return bs58.encode(this.take(32));
  }
  done(): boolean {
    return this.at === this.bytes.length;
  }
}

/** The associated token account of `owner` for `mint`, all base58. */
export function tokenAccountOf(mint: string, owner: string): string {
  return bs58.encode(
    PubkeyUtil.getAssociatedTokenAddress(
      bs58.decode(mint),
      bs58.decode(owner),
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    ),
  );
}

export interface Instruction {
  program: string;
  accounts: string[];
  data: Uint8Array;
}

/** What is known about a token account from the registry, or from the transaction creating it. */
export interface TokenAccount {
  mint: string;
  owner: string;
}

export interface Context {
  me: string;
  network: NetworkId;
  tokenAccounts: Map<string, TokenAccount>;
  /** Lending accounts opened for this account earlier in the transaction. */
  openedLending: Set<string>;
  /** Names registered earlier in the transaction, by hash. */
  registeredNames: Map<string, string>;
  /** Tokens this account opens its own accounts for. */
  openedTokens: Set<string>;
  /** Some step opens this account's own nonce account in its own name. */
  opensNonce: boolean;
}

export function amountOf(units: bigint, decimals: number, rest: Pick<PreviewAmount, "symbol" | "raw" | "asset"> = {}): PreviewAmount {
  return { text: formatBaseUnits(units, decimals), units, decimals, ...rest };
}

export function archAmount(lamports: bigint): PreviewAmount {
  return amountOf(lamports, ARCH_DECIMALS, { symbol: "ARCH", asset: "ARCH" });
}

/** `checkedDecimals`: the Token program refuses the step unless they are the mint's. */
export function tokenAmount(raw: bigint, mint: string | undefined, checkedDecimals: number | null, network: NetworkId): PreviewAmount {
  const known = mint ? lookupKnownToken(mint, network) : null;
  if (known) return amountOf(raw, known.decimals, { symbol: known.symbol, asset: known.mintBase58 });
  if (checkedDecimals !== null && checkedDecimals <= 36) return amountOf(raw, checkedDecimals);
  return amountOf(raw, 0, { raw: true });
}
