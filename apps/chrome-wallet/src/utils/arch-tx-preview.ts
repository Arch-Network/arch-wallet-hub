/**
 * What an Arch transaction a site asks the wallet to sign will do, read
 * from the transaction's own bytes. Nothing the site says about it is used.
 *
 * Only the network's built-in programs are read: System, Token, Associated
 * Token Account and Compute Budget. A step is read only when its data and
 * accounts have exactly the shape that program defines; anything else is
 * reported as unreadable. Any other program can move whatever the signer
 * can, so one unreadable step makes the whole preview incomplete.
 *
 * Instruction layouts: arch-network `program/src/system_instruction.rs` and
 * apl-token 0.14 `src/instruction.rs`.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  PubkeyUtil,
  TOKEN_PROGRAM_ID,
} from "@arch-network/arch-sdk";
import bs58 from "bs58";
import type { ArchMessage } from "../prime/arch-message";
import type { NetworkId } from "../state/types";
import { ARCH_DECIMALS, formatBaseUnits } from "./amount-display";
import { ARCH_BASE_FEE_PER_SIGNATURE, type ArchFee, TOKEN_ACCOUNT_DEPOSIT_LAMPORTS } from "./arch-fee";
import { bytesToHex, hexToBytes } from "./hex";
import { listKnownTokens, lookupKnownToken } from "./known-tokens";

export interface PreviewAmount {
  /** Exact amount, grouped. */
  text: string;
  units: bigint;
  decimals: number;
  /** Absent when the wallet doesn't know the token. */
  symbol?: string;
  /** The token's decimals aren't known, so `text` is in base units. */
  raw?: boolean;
}

export interface PreviewStep {
  title: string;
  /**
   * `out` leaves this account, `in` reaches it, `danger` gives control of it
   * to someone else, `unread` is a step the wallet can't read.
   */
  tone: "out" | "in" | "neutral" | "danger" | "unread";
  amount?: PreviewAmount;
  rows: { label: string; address: string }[];
  note?: string;
}

export interface ArchTxPreview {
  steps: PreviewStep[];
  /** What leaves this account over all steps, one entry per asset. */
  leaving: PreviewAmount[];
  /** Every step was read, and this account is one of the signers. */
  complete: boolean;
  /** Why the preview can't be relied on, when it isn't about one step. */
  problem: string | null;
  /** Some step gives another account or program control of this one. */
  dangerous: boolean;
  fee: ArchFee | null;
  recentBlockhashHex: string;
}

const SYSTEM_PROGRAM = bs58.encode(new Uint8Array(32));
const TOKEN_PROGRAM = bs58.encode(TOKEN_PROGRAM_ID);
const ATA_PROGRAM = bs58.encode(ASSOCIATED_TOKEN_PROGRAM_ID);
const COMPUTE_BUDGET_PROGRAM = bs58.encode(COMPUTE_BUDGET_PROGRAM_ID);

/** Arch Prime's own programs, so an unreadable step at least says whose it is. From its registry. */
const PROGRAM_NAMES: Record<NetworkId, Record<string, string>> = {
  mainnet: {
    "948fc4f4794c9fff7d249114f90176178c483f219b9f42a5d42ab3eb21d23b05": "Arch Prime swap pool",
    "4022dec7e57f757682712b45ddf13a8f324710f4637cefc0ebacc6343caab24c": "Arch Prime market maker",
    "a1ef55dc1509784c6c9228ac602d411f762a4fd857df8855a1813fc303afe690": "Arch Prime swap router",
    "a1bf14cb9e197c446e0b10a9a732524f89dd2b13bd4c3dbd6b5ddcda242178e5": "Arch Prime vaults",
    "907f70a9435dd47bb9f351905e1988962f8d6fe3629f9159a205a41e61be7c38": "Arch Prime lending",
    "e1779558aed6d7b386f2eec68d985042a058c8cbd7660081ed98f34d2c00e266": "Arch Prime perps",
  },
  testnet4: {
    "0e772da22661e26a03badc7d46c4120572c50d579b2ccdf06d65806e60870a53": "Arch Prime swap pool",
    "2b060c7bf7948c4b94daa7615951816448dd15abb062918aaf887cfad1b7acbd": "Arch Prime market maker",
    "f914bcdff9bcc7b98a64983bcfe1eab3dcd2c04c9caf24e1d0ee05f6e22d7ede": "Arch Prime swap router",
    "8f536a09d71acf3456c0b3064457a5d44d3cf1da64e9798c564b93bec180cad3": "Arch Prime vaults",
    "ecf71b9295529af65c2b14f4820ab174c3812a49bbeda782f1ccecd5e2a13c9f": "Arch Prime perps",
  },
};

/** Reads little-endian fields and refuses to run past the end. */
class Reader {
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
  key(): string {
    return bs58.encode(this.take(32));
  }
  done(): boolean {
    return this.at === this.bytes.length;
  }
}

/** Inverse of `archMessageBytes`. Throws unless every byte is accounted for. */
export function parseArchMessage(bytes: Uint8Array): ArchMessage {
  const r = new Reader(bytes);
  const message: ArchMessage = {
    header: {
      num_required_signatures: r.u8(),
      num_readonly_signed_accounts: r.u8(),
      num_readonly_unsigned_accounts: r.u8(),
    },
    account_keys: Array.from({ length: r.count() }, () => Array.from(r.take(32))),
    recent_blockhash: Array.from(r.take(32)),
    instructions: Array.from({ length: r.count() }, () => ({
      program_id_index: r.u8(),
      accounts: Array.from(r.take(r.count())),
      data: Array.from(r.take(r.count())),
    })),
  };
  if (!r.done()) throw new Error("The transaction has extra bytes.");
  return message;
}

/** The associated token account of `owner` for `mint`, all base58. */
function tokenAccountOf(mint: string, owner: string): string {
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

interface Instruction {
  program: string;
  accounts: string[];
  data: Uint8Array;
}

/** What is known about a token account from the registry, or from the transaction creating it. */
interface TokenAccount {
  mint: string;
  owner: string;
}

interface Context {
  me: string;
  network: NetworkId;
  tokenAccounts: Map<string, TokenAccount>;
}

/** An Associated Token Account "create" the ATA program would accept, or null. */
function readTokenAccountCreation({ accounts, data }: Instruction): (TokenAccount & { payer: string; address: string }) | null {
  const [payer, address, owner, mint, system, token] = accounts;
  // Empty data creates it; `[1]` also accepts one that exists and belongs to `owner`.
  if (accounts.length !== 6 || data.length > 1 || (data.length === 1 && data[0] !== 1)) return null;
  if (system !== SYSTEM_PROGRAM || token !== TOKEN_PROGRAM || address !== tokenAccountOf(mint!, owner!)) return null;
  return { payer: payer!, address, owner: owner!, mint: mint! };
}

function amountOf(units: bigint, decimals: number, rest: Pick<PreviewAmount, "symbol" | "raw"> = {}): PreviewAmount {
  return { text: formatBaseUnits(units, decimals), units, decimals, ...rest };
}

function archAmount(lamports: bigint): PreviewAmount {
  return amountOf(lamports, ARCH_DECIMALS, { symbol: "ARCH" });
}

/** Only assets the wallet can name are added up: two unknown tokens may not be the same one. */
function sumLeaving(steps: PreviewStep[]): PreviewAmount[] {
  const known = new Map<string, PreviewAmount>();
  const unknown: PreviewAmount[] = [];
  for (const { tone, amount } of steps) {
    if (tone !== "out" || !amount) continue;
    const { symbol, units, decimals } = amount;
    if (symbol) known.set(symbol, amountOf((known.get(symbol)?.units ?? 0n) + units, decimals, { symbol }));
    else unknown.push(amount);
  }
  return [...known.values(), ...unknown];
}

/** `checkedDecimals`: the Token program refuses the step unless they are the mint's. */
function tokenAmount(raw: bigint, mint: string | undefined, checkedDecimals: number | null, network: NetworkId): PreviewAmount {
  const known = mint ? lookupKnownToken(mint, network) : null;
  if (known) return amountOf(raw, known.decimals, { symbol: known.symbol });
  if (checkedDecimals !== null && checkedDecimals <= 36) return amountOf(raw, checkedDecimals);
  return amountOf(raw, 0, { raw: true });
}

/** Null when the step isn't one of the shapes read here. */
function readSystemStep({ accounts, data }: Instruction, { me }: Context): PreviewStep | null {
  const r = new Reader(data);
  const kind = Number(r.uint(4));
  const [first, second] = accounts;
  switch (kind) {
    case 0: {
      const lamports = r.uint(8);
      r.uint(8);
      const owner = r.key();
      if (!r.done() || accounts.length !== 2) return null;
      if (second === me && owner !== SYSTEM_PROGRAM) {
        return { title: "Hand your account to a program", tone: "danger", rows: [{ label: "Program", address: owner }] };
      }
      return {
        title: "Create an account",
        tone: first === me ? "out" : "neutral",
        amount: archAmount(lamports),
        rows: [
          { label: "New account", address: second! },
          { label: "Controlled by", address: owner },
        ],
      };
    }
    case 1: {
      const owner = r.key();
      if (!r.done() || accounts.length !== 1) return null;
      return {
        title: first === me ? "Hand your account to a program" : "Hand an account to a program",
        tone: first === me ? "danger" : "neutral",
        rows: [
          ...(first === me ? [] : [{ label: "Account", address: first! }]),
          { label: "Program", address: owner },
        ],
        note: first === me ? "The program would control this account and its ARCH." : undefined,
      };
    }
    case 3: {
      const lamports = r.uint(8);
      if (!r.done() || accounts.length !== 2) return null;
      const amount = archAmount(lamports);
      if (first === me) return { title: "Send ARCH", tone: "out", amount, rows: [{ label: "To", address: second! }] };
      if (second === me) return { title: "Receive ARCH", tone: "in", amount, rows: [{ label: "From", address: first! }] };
      return {
        title: "ARCH moves between other accounts",
        tone: "neutral",
        amount,
        rows: [
          { label: "From", address: first! },
          { label: "To", address: second! },
        ],
      };
    }
    case 4: {
      r.uint(8);
      if (!r.done() || accounts.length !== 1) return null;
      return { title: "Reserve space for an account", tone: "neutral", rows: [{ label: "Account", address: first! }] };
    }
    default:
      return null;
  }
}

const AUTHORITY_KINDS = ["Mint authority", "Freeze authority", "Owner", "Close authority"];

function readTokenStep({ accounts, data }: Instruction, ctx: Context): PreviewStep | null {
  const { me, network, tokenAccounts } = ctx;
  const r = new Reader(data);
  const kind = r.u8();
  const mintRow = (mint: string | undefined) =>
    mint && !lookupKnownToken(mint, network) ? [{ label: "Unknown token", address: mint }] : [];

  switch (kind) {
    case 3:
    case 12: {
      const checked = kind === 12;
      const raw = r.uint(8);
      const decimals = checked ? r.u8() : null;
      if (!r.done() || accounts.length !== (checked ? 4 : 3)) return null;
      const [source, destination, authority] = checked ? [accounts[0]!, accounts[2]!, accounts[3]!] : (accounts as [string, string, string]);
      const from = tokenAccounts.get(source);
      const to = tokenAccounts.get(destination);
      // Both sides of a token transfer hold the same mint, or it fails.
      const mint = checked ? accounts[1]! : (from?.mint ?? to?.mint);
      const amount = tokenAmount(raw, mint, decimals, network);
      const symbol = amount.symbol ?? "tokens";
      const toRow = to ? { label: "To", address: to.owner } : { label: "To token account", address: destination };
      const fromRow = from ? { label: "From", address: from.owner } : { label: "From token account", address: source };
      if (authority === me || from?.owner === me) {
        const own = to?.owner === me && from?.owner === me;
        return {
          title: own ? `Move ${symbol} within your account` : `Send ${symbol}`,
          tone: own ? "neutral" : "out",
          amount,
          rows: [...(from?.owner === me ? [] : [fromRow]), ...(own ? [] : [toRow]), ...mintRow(mint)],
        };
      }
      if (to?.owner === me) return { title: `Receive ${symbol}`, tone: "in", amount, rows: [fromRow, ...mintRow(mint)] };
      return { title: "Tokens move between other accounts", tone: "neutral", amount, rows: [fromRow, toRow, ...mintRow(mint)] };
    }
    case 4:
    case 13: {
      const checked = kind === 13;
      const raw = r.uint(8);
      const decimals = checked ? r.u8() : null;
      if (!r.done() || accounts.length !== (checked ? 4 : 3)) return null;
      const [source, delegate, owner] = checked ? [accounts[0]!, accounts[2]!, accounts[3]!] : (accounts as [string, string, string]);
      const mint = checked ? accounts[1]! : tokenAccounts.get(source)?.mint;
      const mine = owner === me || tokenAccounts.get(source)?.owner === me;
      const amount = tokenAmount(raw, mint, decimals, network);
      return {
        title: `Let another account spend ${mine ? "your " : ""}${amount.symbol ?? "tokens"}`,
        tone: mine ? "danger" : "neutral",
        amount,
        rows: [{ label: "Spender", address: delegate }, ...mintRow(mint)],
        note: mine ? "It can take up to this amount later, without asking you again." : undefined,
      };
    }
    case 5:
      if (!r.done() || accounts.length !== 2) return null;
      return { title: "Remove a spending permission", tone: "neutral", rows: [{ label: "Token account", address: accounts[0]! }] };
    case 6: {
      const authority = AUTHORITY_KINDS[r.u8()];
      const next = r.u8() === 1 ? r.key() : null;
      if (!r.done() || !authority || accounts.length !== 2) return null;
      const mine = accounts[1] === me || tokenAccounts.get(accounts[0]!)?.owner === me;
      const token = tokenAccounts.get(accounts[0]!)?.mint;
      return {
        title: next ? "Give away control of a token account" : "Give up control of a token account",
        tone: mine ? "danger" : "neutral",
        rows: [
          { label: "Token account", address: accounts[0]! },
          ...(next ? [{ label: `New ${authority.toLowerCase()}`, address: next }] : []),
          ...mintRow(token),
        ],
        note: mine && authority === "Owner" ? "Every token in it would belong to someone else." : undefined,
      };
    }
    case 8:
    case 15: {
      const raw = r.uint(8);
      const decimals = kind === 15 ? r.u8() : null;
      if (!r.done() || accounts.length !== 3) return null;
      const [source, mint, authority] = accounts as [string, string, string];
      const amount = tokenAmount(raw, mint, decimals, network);
      const mine = authority === me || tokenAccounts.get(source)?.owner === me;
      return { title: `Destroy ${amount.symbol ?? "tokens"}`, tone: mine ? "out" : "neutral", amount, rows: mintRow(mint) };
    }
    case 9: {
      if (!r.done() || accounts.length !== 3) return null;
      const [account, destination, authority] = accounts as [string, string, string];
      const mine = authority === me || tokenAccounts.get(account)?.owner === me;
      return {
        title: "Close an empty token account",
        tone: "neutral",
        rows: [
          { label: "Token account", address: account },
          ...(mine && destination === me ? [] : [{ label: "Its ARCH deposit goes to", address: destination }]),
        ],
      };
    }
    default:
      return null;
  }
}

function readStep(instruction: Instruction, ctx: Context): PreviewStep | null {
  try {
    switch (instruction.program) {
      case SYSTEM_PROGRAM:
        return readSystemStep(instruction, ctx);
      case TOKEN_PROGRAM:
        return readTokenStep(instruction, ctx);
      case ATA_PROGRAM: {
        const created = readTokenAccountCreation(instruction);
        if (!created) return null;
        const token = lookupKnownToken(created.mint, ctx.network);
        return {
          title: token ? `Open an account for ${token.symbol}` : "Open a token account",
          tone: "neutral",
          rows: [
            ...(created.owner === ctx.me ? [] : [{ label: "For", address: created.owner }]),
            ...(token ? [] : [{ label: "Unknown token", address: created.mint }]),
          ],
          note:
            created.payer === ctx.me
              ? `You pay a ${formatBaseUnits(TOKEN_ACCOUNT_DEPOSIT_LAMPORTS, ARCH_DECIMALS)} ARCH deposit if it doesn't exist yet.`
              : undefined,
        };
      }
      default:
        return null;
    }
  } catch {
    // Data shorter than its program's shape.
    return null;
  }
}

/** Compute limits move nothing and cost nothing, so they get no line of their own. */
function isComputeLimit({ program, accounts, data }: Instruction): boolean {
  return program === COMPUTE_BUDGET_PROGRAM && accounts.length === 0 && data.length === 8 && data[0]! <= 1 && !data[1] && !data[2] && !data[3];
}

/**
 * `messageHex` must already have passed `archMessageMismatch`.
 * `archAddress` is the account that would sign, in base58.
 */
export function previewArchMessage(messageHex: string, archAddress: string, network: NetworkId): ArchTxPreview {
  const message = parseArchMessage(hexToBytes(messageHex));
  const { num_required_signatures: signatures } = message.header;
  const keys = message.account_keys.map((key) => bs58.encode(Uint8Array.from(key)));
  const instructions = message.instructions.map(({ program_id_index, accounts, data }): Instruction => {
    const at = (index: number) => {
      const key = keys[index];
      if (key === undefined) throw new Error("The transaction names an account it doesn't include.");
      return key;
    };
    return { program: at(program_id_index), accounts: accounts.map(at), data: Uint8Array.from(data) };
  });

  const tokenAccounts = new Map<string, TokenAccount>(
    listKnownTokens(network).map(({ mintBase58: mint }) => [tokenAccountOf(mint, archAddress), { mint, owner: archAddress }]),
  );
  for (const instruction of instructions) {
    const created = instruction.program === ATA_PROGRAM ? readTokenAccountCreation(instruction) : null;
    if (created) tokenAccounts.set(created.address, { mint: created.mint, owner: created.owner });
  }

  const ctx: Context = { me: archAddress, network, tokenAccounts };
  const steps = instructions
    .filter((instruction) => !isComputeLimit(instruction))
    .map((instruction): PreviewStep => {
      const step = readStep(instruction, ctx);
      if (step) return step;
      const name = PROGRAM_NAMES[network][bytesToHex(bs58.decode(instruction.program))];
      return {
        title: name ? `Use ${name}` : "Use a program the wallet doesn't know",
        tone: "unread",
        rows: [{ label: "Program", address: instruction.program }],
      };
    });

  const signs = keys.slice(0, signatures).includes(archAddress);
  return {
    steps,
    leaving: sumLeaving(steps),
    complete: signs && steps.length > 0 && steps.every((step) => step.tone !== "unread"),
    problem: signs ? (steps.length > 0 ? null : "This transaction does nothing the wallet can show.") : "This account isn't one of the transaction's signers.",
    dangerous: steps.some((step) => step.tone === "danger"),
    fee: keys[0] && signatures > 0 ? { feeLamports: ARCH_BASE_FEE_PER_SIGNATURE * BigInt(signatures), feePayer: keys[0] } : null,
    recentBlockhashHex: bytesToHex(message.recent_blockhash),
  };
}
