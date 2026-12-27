/**
 * What an Arch transaction a site asks the wallet to sign will do, read
 * from the transaction's own bytes. Nothing the site says about it is used.
 *
 * Two kinds of program are read: the network's built-in ones (System, Token,
 * Associated Token Account, Compute Budget) here, and Arch Prime's own in
 * `arch-prime-steps.ts`. A step is read only when its data and accounts have
 * exactly the shape that program defines; anything else is reported as
 * unreadable. Any other program can move whatever the signer can, so one
 * unreadable step makes the whole preview incomplete.
 *
 * The exception is a step that doesn't name this account: a program can only
 * use the signatures of accounts it was given (arch-network
 * `runtime/src/invoke_context.rs`, `PrivilegeEscalation`).
 *
 * Instruction layouts: arch-network `program/src/system_instruction.rs` and
 * apl-token 0.14 `src/instruction.rs`.
 */
import bs58 from "bs58";
import type { ArchMessage } from "../prime/arch-message";
import type { NetworkId } from "../state/types";
import { ARCH_DECIMALS, formatBaseUnits } from "./amount-display";
import { ARCH_BASE_FEE_PER_SIGNATURE, type ArchFee, TOKEN_ACCOUNT_DEPOSIT_LAMPORTS } from "./arch-fee";
import { isMarketMakerAccount, primeProgramName, readPrimeStep } from "./arch-prime-steps";
import {
  amountOf,
  archAmount,
  ATA_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
  type Context,
  type Flow,
  HOUSEKEEPING,
  type Instruction,
  type PreviewAmount,
  type PreviewStep,
  type ReadResult,
  Reader,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  type TokenAccount,
  tokenAccountOf,
  tokenAmount,
} from "./arch-tx-step";
import { bytesToHex, hexToBytes } from "./hex";
import { listKnownTokens, lookupKnownToken } from "./known-tokens";
import { ADVANCE_NONCE, durableNonceAccount, NONCE_RENT_LAMPORTS, NONCE_SEED, NONCE_SPACE, ownNonceAccount } from "./nonce-account";

export type { PreviewAmount, PreviewStep } from "./arch-tx-step";

export interface ArchTxPreview {
  steps: PreviewStep[];
  /**
   * What the steps add up to, one entry per asset. An asset that both leaves
   * and comes back within the transaction appears once, by the difference.
   */
  leaving: PreviewAmount[];
  arriving: PreviewAmount[];
  /** New debt. */
  owing: PreviewAmount[];
  /** Every step was read, and this account is one of the signers. */
  complete: boolean;
  /** Why the preview can't be relied on, when it isn't about one step. */
  problem: string | null;
  /** Some step gives another account or program control of this one. */
  dangerous: boolean;
  fee: ArchFee | null;
  recentBlockhashHex: string;
  /**
   * The nonce account whose stored value stands in place of a recent block,
   * for a transaction that runs under one.
   */
  nonceAccount: string | null;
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

/** An Associated Token Account "create" the ATA program would accept, or null. */
function readTokenAccountCreation({ accounts, data }: Instruction): (TokenAccount & { payer: string; address: string }) | null {
  const [payer, address, owner, mint, system, token] = accounts;
  // Empty data creates it; `[1]` also accepts one that exists and belongs to `owner`.
  if (accounts.length !== 6 || data.length > 1 || (data.length === 1 && data[0] !== 1)) return null;
  if (system !== SYSTEM_PROGRAM || token !== TOKEN_PROGRAM || address !== tokenAccountOf(mint!, owner!)) return null;
  return { payer: payer!, address, owner: owner!, mint: mint! };
}

const flowsOf = ({ flows, tone, amount, gets }: PreviewStep): Flow[] =>
  flows ?? [
    ...(amount && (tone === "out" || tone === "in") ? [{ way: tone, amount }] : []),
    ...(gets ? [{ way: "in" as const, amount: gets }] : []),
  ];

/**
 * Only assets the wallet can name are added up: two unknown tokens may not be
 * the same one. An amount the transaction doesn't state can't be subtracted,
 * so an asset with one is listed as it is, both ways.
 */
function addUp(steps: PreviewStep[]): Pick<ArchTxPreview, "leaving" | "arriving" | "owing"> {
  const leaving: PreviewAmount[] = [];
  const arriving: PreviewAmount[] = [];
  const later: PreviewAmount[] = [];
  const owing = new Map<string, PreviewAmount>();
  const byAsset = new Map<string, { out: PreviewAmount[]; in: PreviewAmount[] }>();
  for (const { way, amount } of steps.flatMap(flowsOf)) {
    if (!amount.asset) {
      if (way === "out") leaving.push(amount);
    } else if (way === "debt") {
      const units = (owing.get(amount.asset)?.units ?? 0n) + amount.units;
      owing.set(amount.asset, { ...amount, units, text: formatBaseUnits(units, amount.decimals) });
    } else if (amount.later) {
      later.push(amount);
    } else {
      const both = byAsset.get(amount.asset) ?? { out: [], in: [] };
      both[way].push(amount);
      byAsset.set(amount.asset, both);
    }
  }
  const unknown = leaving.splice(0);
  const sum = (amounts: PreviewAmount[]) => amounts.reduce((total, { units }) => total + units, 0n);
  const isLoose = (amounts: PreviewAmount[]) => amounts.some(({ bound }) => bound);
  for (const both of byAsset.values()) {
    const put = (to: PreviewAmount[], units: bigint, bound: "min" | "max" | null) => {
      const { symbol, asset, decimals } = (both.out[0] ?? both.in[0])!;
      if (units > 0n) to.push(amountOf(units, decimals, { symbol, asset, ...(bound ? { bound } : {}) }));
    };
    const open = [...both.out, ...both.in].some((amount) => amount.open);
    if (open) {
      for (const way of ["out", "in"] as const) {
        const [to, bound] = way === "out" ? ([leaving, "max"] as const) : ([arriving, "min"] as const);
        const stated = both[way].filter((amount) => !amount.open);
        put(to, sum(stated), isLoose(stated) ? bound : null);
        to.push(...both[way].filter((amount) => amount.open));
      }
      continue;
    }
    const net = sum(both.out) - sum(both.in);
    const loose = isLoose([...both.out, ...both.in]);
    put(leaving, net, loose ? "max" : null);
    put(arriving, -net, loose ? "min" : null);
  }
  return { leaving: [...leaving, ...unknown], arriving: [...arriving, ...later], owing: [...owing.values()] };
}

function openNonce(lamports: bigint): PreviewStep {
  return {
    title: "Set up your account's transaction counter",
    tone: "neutral",
    rows: [],
    note: `Needed once. It keeps a ${formatBaseUnits(lamports, ARCH_DECIMALS)} ARCH deposit.`,
  };
}

/** `InitializeNonceAccount` of this account's own nonce account, with this account in charge of it. */
function isNonceOpening({ accounts, data }: Pick<Instruction, "accounts" | "data">, me: string): boolean {
  return (
    data.length === 36 &&
    [11, 0, 0, 0].every((byte, i) => data[i] === byte) &&
    bs58.encode(data.subarray(4)) === me &&
    accounts.length === 1 &&
    accounts[0] === ownNonceAccount(me)
  );
}

/**
 * An account that carries data can't send ARCH or pay a fee. With 68 bytes it
 * is also an unopened nonce account, which anyone may open in their own name
 * and then empty (arch-network `programs/system/src/lib.rs`).
 */
const takesSpace = (): PreviewStep => ({
  title: "Lock your account",
  tone: "danger",
  rows: [],
  note: "It could no longer send ARCH, and someone else could take what it holds.",
});

function readSystemStep({ accounts, data }: Instruction, { me, opensNonce }: Context): ReadResult {
  const r = new Reader(data);
  const kind = Number(r.uint(4));
  const [first, second] = accounts;
  switch (kind) {
    case 0: {
      const lamports = r.uint(8);
      r.uint(8);
      const owner = r.key();
      if (!r.done() || accounts.length !== 2) return null;
      if (second === me) {
        return owner === SYSTEM_PROGRAM ? takesSpace() : { title: "Hand your account to a program", tone: "danger", rows: [{ label: "Program", address: owner }] };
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
      if (first === me && second === ownNonceAccount(me) && lamports <= NONCE_RENT_LAMPORTS) return openNonce(lamports);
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
      if (first === me) return takesSpace();
      return { title: "Reserve space for an account", tone: "neutral", rows: [{ label: "Account", address: first! }] };
    }
    // Opening this account's own nonce account, at the one address only it can open.
    case 5:
    case 6: {
      const create = kind === 5;
      const base = r.key();
      const seed = new TextDecoder().decode(r.take(Number(r.uint(8))));
      const lamports = create ? r.uint(8) : 0n;
      const space = r.uint(8);
      const owner = r.key();
      const [payer, account] = create ? [first, second] : [second, first];
      if (!r.done() || accounts.length !== 2 || payer !== me || base !== me || account !== ownNonceAccount(me)) return null;
      // Left unopened, it would be anyone's to open in their own name.
      if (!opensNonce) return null;
      if (seed !== NONCE_SEED || space !== NONCE_SPACE || owner !== SYSTEM_PROGRAM || lamports > NONCE_RENT_LAMPORTS) return null;
      return create ? openNonce(lamports) : HOUSEKEEPING;
    }
    // Moving a nonce on keeps a transaction from running twice. Only its authority can.
    case ADVANCE_NONCE:
      return r.done() && accounts.length === 2 && second === me ? HOUSEKEEPING : null;
    case 11:
      return isNonceOpening({ accounts, data }, me) ? HOUSEKEEPING : null;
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
          title: own
            ? `Move ${symbol} within your account`
            : mint && isMarketMakerAccount(network, destination, mint)
              ? `Pay ${symbol} to Arch Prime's market maker`
              : `Send ${symbol}`,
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
      // The program wants it empty of tokens, except of wrapped ARCH, and sends on all the ARCH it holds.
      const givesAway = mine && destination !== me;
      return {
        title: givesAway ? "Close your token account and give away its ARCH" : "Close a token account",
        tone: givesAway ? "danger" : "neutral",
        rows: [
          { label: "Token account", address: account },
          ...(destination === me ? [] : [{ label: "Its ARCH goes to", address: destination }]),
        ],
        note: givesAway ? "The transaction doesn't say how much ARCH it holds. Wrapped ARCH counts." : destination === me ? "All the ARCH it holds comes to you." : undefined,
      };
    }
    default:
      return null;
  }
}

function readStep(instruction: Instruction, ctx: Context): ReadResult {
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
        if (token && created.owner === ctx.me && created.payer === ctx.me) {
          ctx.openedTokens.add(token.symbol);
          return HOUSEKEEPING;
        }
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
      case COMPUTE_BUDGET_PROGRAM:
        return isComputeLimit(instruction) ? HOUSEKEEPING : null;
      default:
        return readPrimeStep(instruction, ctx);
    }
  } catch {
    // Data shorter than its program's shape.
    return null;
  }
}

/** Compute limits move nothing and cost nothing. */
function isComputeLimit({ accounts, data }: Instruction): boolean {
  return accounts.length === 0 && data.length === 8 && data[0]! <= 1 && !data[1] && !data[2] && !data[3];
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

  const ctx: Context = {
    me: archAddress,
    network,
    tokenAccounts,
    openedLending: new Set(),
    registeredNames: new Map(),
    openedTokens: new Set(),
    opensNonce: instructions.some((instruction) => instruction.program === SYSTEM_PROGRAM && isNonceOpening(instruction, archAddress)),
  };
  const isMine = (account: string) =>
    account === archAddress || account === ownNonceAccount(archAddress) || tokenAccounts.get(account)?.owner === archAddress;
  const steps = instructions.flatMap((instruction): PreviewStep[] => {
    const read = readStep(instruction, ctx);
    if (read === HOUSEKEEPING) return [];
    if (read) return [read];
    const name = primeProgramName(network, instruction.program);
    const rows = [{ label: "Program", address: instruction.program }];
    // The fee payer pays for compute settings without being named by them.
    if (instruction.program === COMPUTE_BUDGET_PROGRAM || instruction.accounts.some(isMine)) {
      return [{ title: name ? `Use ${name}` : "Use a program the wallet doesn't know", tone: "unread", rows }];
    }
    // Arch Prime's side of a trade, such as issuing the tokens it then sends here.
    return name ? [] : [{ title: "A step that doesn't use your account", tone: "neutral", rows }];
  });
  // Every swap makes sure of these, whether or not they exist, so they share a line under what the swap does.
  if (ctx.openedTokens.size > 0) {
    const deposit = formatBaseUnits(TOKEN_ACCOUNT_DEPOSIT_LAMPORTS, ARCH_DECIMALS);
    const symbols = [...ctx.openedTokens];
    steps.push({
      title: `Open ${symbols.length > 1 ? "accounts" : "an account"} for ${new Intl.ListFormat("en").format(symbols)}`,
      tone: "neutral",
      rows: [],
      note: `You pay a ${deposit} ARCH deposit ${symbols.length > 1 ? "for each one that" : "if it"} doesn't exist yet.`,
    });
  }

  const signs = keys.slice(0, signatures).includes(archAddress);
  return {
    steps,
    ...addUp(steps),
    complete: signs && steps.length > 0 && steps.every((step) => step.tone !== "unread"),
    problem: signs ? (steps.length > 0 ? null : "This transaction does nothing the wallet can show.") : "This account isn't one of the transaction's signers.",
    dangerous: steps.some((step) => step.tone === "danger"),
    fee: keys[0] && signatures > 0 ? { feeLamports: ARCH_BASE_FEE_PER_SIGNATURE * BigInt(signatures), feePayer: keys[0] } : null,
    recentBlockhashHex: bytesToHex(message.recent_blockhash),
    nonceAccount: durableNonceAccount(message),
  };
}
