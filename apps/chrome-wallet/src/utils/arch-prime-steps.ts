/**
 * What the steps of an Arch Prime transaction do: swaps, vaults, lending,
 * perps, limit orders, names and withdrawals off Arch.
 *
 * Each program is pinned to the address Arch Prime runs it at, because the
 * promises shown here ("at least this much back") are the program's own to
 * keep. Where a program leaves the choice of account to the transaction, the
 * account is checked here to be this wallet's: several of them would happily
 * pay out to, or pay off the loan of, somebody else.
 *
 * Addresses: arch-prime `packages/sdk/src/registry`. Layouts: that SDK's
 * instruction builders, checked against each program's source.
 */
import { keccak_256 } from "@noble/hashes/sha3";
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";
import { programAddress } from "../prime/arch-message";
import type { NetworkId } from "../state/types";
import { formatBaseUnits } from "./amount-display";
import { Reader } from "./arch-message-reader";
import {
  archAmount,
  type Context,
  type Flow,
  HOUSEKEEPING,
  type Instruction,
  type PreviewAmount,
  type PreviewStep,
  type ReadResult,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  tokenAccountOf,
  tokenAmount,
} from "./arch-tx-step";
import { bytesToHex, hexToBytes } from "./hex";
import { type KnownTokenMeta, listKnownTokens, lookupKnownToken } from "./known-tokens";

const { sha256 } = bitcoin.crypto;

/** Every value is 32 bytes of hex. */
interface Deployment {
  swapPool: string;
  marketMaker: string;
  /** The program and settings limit orders are held under. */
  limitOrders: { program: string; config: string };
  router: string;
  vaults: string;
  /** Share mint to the asset it is bought with and paid out in. Anyone can open a vault; only these are Arch Prime's. */
  vaultAssets: Record<string, string>;
  lending: { program: string; group: string }[];
  perps: { program: string; exchange: string; cash: string };
  names: string;
  bitcoinBridge: { program: string; mint: string; initialAdmin: string };
  bridge: string | null;
}

const DEPLOYMENTS: Record<NetworkId, Deployment> = {
  mainnet: {
    swapPool: "948fc4f4794c9fff7d249114f90176178c483f219b9f42a5d42ab3eb21d23b05",
    marketMaker: "4022dec7e57f757682712b45ddf13a8f324710f4637cefc0ebacc6343caab24c",
    limitOrders: {
      program: "4022dec7e57f757682712b45ddf13a8f324710f4637cefc0ebacc6343caab24c",
      config: "28b75202a29e677e20f2f32ade170a82eea56ae324dd5915809029e352ca554b",
    },
    router: "a1ef55dc1509784c6c9228ac602d411f762a4fd857df8855a1813fc303afe690",
    vaults: "a1bf14cb9e197c446e0b10a9a732524f89dd2b13bd4c3dbd6b5ddcda242178e5",
    vaultAssets: {
      "9e928ffe139436e2baabb05317c69ed5eb2676646f8bd2d65e2faae6a8e3867c": "5b29d2ff08829791698237a6d056ec9fab29187072819b7bf7a43e431f027f18",
      "a5a8683f428935ac46055c8708e95f3c9c139639419015a9702441b19ed81b04": "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4",
    },
    lending: [
      {
        program: "907f70a9435dd47bb9f351905e1988962f8d6fe3629f9159a205a41e61be7c38",
        group: "ec1c698edee39cad5dfcb5d71671609adb269fada81985a5506e858db620d9a1",
      },
      {
        program: "6402d1c67885728ff40670d68a89ef6d706b4a8ed7913d910a34d33842538560",
        group: "5e42b12d1b1a2fc7bff941e766217e65f0fddcd03248bfab721cd85fc613d302",
      },
    ],
    perps: {
      program: "e1779558aed6d7b386f2eec68d985042a058c8cbd7660081ed98f34d2c00e266",
      exchange: "990e99f14585dd86e77370d39821a3eb66aaa9a296d8be75cfe873210c231be9",
      cash: "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4",
    },
    names: "37f1e7d167975dd64dd4f44feb12022297cd67a77f9f48b97502e354c47adad9",
    bitcoinBridge: {
      program: "85b49cefeec08506ef9bf0a641abe5a0d85fe584a380eb66442a3f6fe1f8ca11",
      mint: "5b29d2ff08829791698237a6d056ec9fab29187072819b7bf7a43e431f027f18",
      initialAdmin: "723e5dcb29a64d0d98510b2435bd70f5a008d4ced78de4e5299079c878b7b011",
    },
    bridge: "d14535a471647c7246c9ff0d79097ebef3f914b9dce2bf6cee428893b2b5c98b",
  },
  testnet4: {
    swapPool: "0e772da22661e26a03badc7d46c4120572c50d579b2ccdf06d65806e60870a53",
    marketMaker: "2b060c7bf7948c4b94daa7615951816448dd15abb062918aaf887cfad1b7acbd",
    limitOrders: {
      program: "7a68831501d3a9806feff162e82815a36e1732964a2edd2b461faf69575c3628",
      config: "60dcc900483420626bf2194b10ad963eade440993fae3afc911e44f0ff6c2269",
    },
    router: "f914bcdff9bcc7b98a64983bcfe1eab3dcd2c04c9caf24e1d0ee05f6e22d7ede",
    vaults: "8f536a09d71acf3456c0b3064457a5d44d3cf1da64e9798c564b93bec180cad3",
    vaultAssets: {
      "0e0c872533ab069fc099e068faa9f46894e467901f446d7d6ec5a92e5f8c2f6f": "8eaa71af851ce2e33e062f648a72f072ea3ff7e4734c898d35213f7f75b2f495",
      "7168649ad19ed0dc1918870b2a98eaca0bf1398d4847ff8eaab06a202da91884": "b777dde3980c8269fbab860d921deb2a155f9e423bc4686b5cf7c731d899073c",
    },
    lending: [],
    perps: {
      program: "ecf71b9295529af65c2b14f4820ab174c3812a49bbeda782f1ccecd5e2a13c9f",
      exchange: "07334d22b87d61cbf6800f2d44fcce8a4d490275ec6da8e8435f0d56f876beee",
      cash: "b777dde3980c8269fbab860d921deb2a155f9e423bc4686b5cf7c731d899073c",
    },
    names: "3d9fbaa282268d8453a924692f254ad6c610668f36512db9fb50325ac2e4e079",
    bitcoinBridge: {
      program: "773c29f44c85c5ee0995a568a78aa6537a8d2fda2fc924518e2edf1172d85dc9",
      mint: "8eaa71af851ce2e33e062f648a72f072ea3ff7e4734c898d35213f7f75b2f495",
      initialAdmin: "9299f451a72e4033198d08a163eb75d23b96a85989de6536ebdb1fb90e524cd6",
    },
    bridge: null,
  },
};

const b58 = (hex: string) => bs58.encode(hexToBytes(hex));
const ascii = (text: string) => new TextEncoder().encode(text);
const u32 = (n: number) => Uint8Array.of(n, n >>> 8, n >>> 16, n >>> 24);
/** Program and key arguments are base58, seeds are bytes. */
const pda = (program: string, ...seeds: Uint8Array[]) => bs58.encode(programAddress(seeds, bs58.decode(program)));
const bytesOf = (key: string): Uint8Array => bs58.decode(key);

/* ───────────── Shared shapes ───────────── */

const known = (mint: string, { network }: Context): KnownTokenMeta | null => lookupKnownToken(mint, network);
const amountIn = (units: bigint, mint: string, ctx: Context) => tokenAmount(units, mint, null, ctx.network);
const isMyTokenAccount = (account: string, mint: string, { me }: Context) => account === tokenAccountOf(mint, me);

/** An amount the transaction leaves to the program, in words. */
function openAmount(text: string, token: KnownTokenMeta): PreviewAmount {
  return { text, units: 0n, decimals: token.decimals, symbol: token.symbol, asset: token.mintBase58, open: true };
}

/** `pay` for `get`, or a warning when `get` goes to a token account that isn't this wallet's. */
function exchange(
  { title, pay, get, getMint, destination, note }: { title: string; pay: PreviewAmount; get: PreviewAmount; getMint: string; destination: string; note?: string },
  ctx: Context,
): PreviewStep {
  if (!isMyTokenAccount(destination, getMint, ctx)) return paidToSomeoneElse(title, pay, destination);
  return { title, tone: "out", amount: pay, gets: get, rows: [], note: get.units === 0n && !get.open ? "It sets no minimum, so you could get almost nothing back." : note };
}

function paidToSomeoneElse(title: string, amount: PreviewAmount, destination: string): PreviewStep {
  return {
    title: `${title}, paid to someone else`,
    tone: "danger",
    amount,
    flows: [{ way: "out", amount }],
    rows: [{ label: "To token account", address: destination }],
  };
}

/**
 * Rent for the records these steps open: 2 lamports a byte, with 128 bytes added
 * to each. The largest, a lending account of 2,312 bytes, takes 0.00000488 ARCH.
 */
const DEPOSIT = "an ARCH deposit of less than 0.00001 ARCH.";
const ALSO_DEPOSIT = `It also takes ${DEPOSIT}`;

/* ───────────── Swaps ───────────── */

/** Length of each route step after its tag: vault mint, vault redeem, pool, market maker, treasury mint. */
const ROUTE_STEP_LENGTHS: Record<number, number> = { 0: 0, 1: 0, 2: 18, 3: 33, 4: 72 };

/** arch-swap-router `src/instruction.rs`, `RouteExactInV1`. The router measures the final balance against the minimum itself. */
function readRouterStep({ accounts, data }: Instruction, ctx: Context): ReadResult {
  const r = new Reader(data);
  if (r.u8() !== 0) return null;
  const spend = r.uint(8);
  const minimum = r.uint(8);
  r.uint(8);
  const count = r.u8();
  for (let i = 0; i < count; i++) {
    const length = ROUTE_STEP_LENGTHS[r.u8()];
    if (length === undefined) return null;
    r.take(length);
  }
  if (!r.done() || count < 1 || count > 3 || accounts.length < 2 + 2 * (count + 1) || accounts[0] !== ctx.me) return null;
  const [sell, source] = [accounts[2]!, accounts[3]!];
  const [buy, destination] = [accounts[2 + 2 * count]!, accounts[3 + 2 * count]!];
  const [from, to] = [known(sell, ctx), known(buy, ctx)];
  if (!from || !to || sell === buy || !isMyTokenAccount(source, sell, ctx)) return null;
  return exchange(
    {
      title: `Swap ${from.symbol} for ${to.symbol}`,
      pay: amountIn(spend, sell, ctx),
      get: { ...amountIn(minimum, buy, ctx), bound: "min" },
      getMint: buy,
      destination,
    },
    ctx,
  );
}

/** CLAMM `swap_v2`. The pool only checks each token account's mint, not whose it is. */
function readPoolStep({ accounts, data }: Instruction, ctx: Context): ReadResult {
  const r = new Reader(data);
  if (bytesToHex(r.take(8)) !== "2b04ed0b1ac91e62") return null;
  const amount = r.uint(8);
  const threshold = r.uint(8);
  const priceLimit = r.uint(16);
  const spendsExactly = r.bool();
  const aToB = r.bool();
  if (r.u8() !== 0 || !r.done() || accounts.length < 15 || accounts[2] !== ctx.me) return null;
  // With a price limit the pool may stop short of the amount asked for. Without one,
  // it still may when it runs out of liquidity, unless the amount is the one to receive.
  if (!spendsExactly && priceLimit !== 0n) return null;
  const a = { mint: accounts[4]!, account: accounts[6]! };
  const b = { mint: accounts[5]!, account: accounts[8]! };
  const [sell, buy] = aToB ? [a, b] : [b, a];
  const [from, to] = [known(sell.mint, ctx), known(buy.mint, ctx)];
  if (!from || !to) return null;
  const [pay, get] = spendsExactly ? [amount, threshold] : [threshold, amount];
  return exchange(
    {
      title: `Swap ${from.symbol} for ${to.symbol}`,
      pay: { ...amountIn(pay, sell.mint, ctx), bound: "max" },
      get: { ...amountIn(get, buy.mint, ctx), ...(spendsExactly ? { bound: "min" as const } : {}) },
      getMint: buy.mint,
      destination: buy.account,
    },
    ctx,
  );
}

/* ───────────── Market maker and limit orders ───────────── */

/** PropAMM spot_fee.rs charges once on gross input, rounded down to whole atoms. */
function readSpotFee(r: Reader, program: string, gross: bigint, mint: string, ctx: Context) {
  const bps = r.uint(2);
  const recipient = r.key();
  const units = (gross * bps) / 10_000n;
  if (!r.done() || bps >= 10_000n || units === 0n || !known(mint, ctx)) return null;
  if (recipient === ctx.me || recipient !== pda(program, ascii("spot_fees"))) return null;
  return { recipient, amount: amountIn(units, mint, ctx), rate: `${formatBaseUnits(bps, 2)}%` };
}

/** prop-amm `program/src/instruction.rs`. */
function readMarketMakerStep({ program, accounts, data }: Instruction, ctx: Context): ReadResult {
  const r = new Reader(data);
  const tag = r.u8();
  if (tag === 12) {
    const [user, mint, source, destination, token] = accounts;
    if (accounts.length !== 5 || user !== ctx.me || !mint || token !== TOKEN_PROGRAM) return null;
    const gross = r.uint(8);
    const fee = readSpotFee(r, program, gross, mint, ctx);
    if (!fee || source !== tokenAccountOf(mint, user) || destination !== tokenAccountOf(mint, fee.recipient)) return null;
    return { title: `Swap fee (${fee.rate})`, tone: "out", amount: fee.amount, rows: [] };
  }
  // AssertDeadline: fails the whole transaction after a time, and does nothing else.
  if (tag !== 2) return tag === 10 && data.length === 9 && accounts.length === 0 ? HOUSEKEEPING : null;
  // ExecuteTrade. Without the last field the minimum is a setting on chain, which can't be shown.
  const side = r.u8();
  r.take(32);
  const spend = r.uint(8);
  const minimum = r.uint(8);
  if (!r.done() || side > 1 || accounts.length !== 13 || accounts[2] !== ctx.me) return null;
  const base = { mint: accounts[8]!, account: accounts[6]! };
  const quote = { mint: accounts[9]!, account: accounts[7]! };
  const [sell, buy] = side === 0 ? [quote, base] : [base, quote];
  const [from, to] = [known(sell.mint, ctx), known(buy.mint, ctx)];
  if (!from || !to) return null;
  return exchange(
    {
      title: `Swap ${from.symbol} for ${to.symbol}`,
      pay: amountIn(spend, sell.mint, ctx),
      get: { ...amountIn(minimum, buy.mint, ctx), bound: "min" },
      getMint: buy.mint,
      destination: buy.account,
    },
    ctx,
  );
}

/** prop-amm `create_limit_order.rs` and `cancel_limit_order.rs`. */
function readLimitOrderStep({ program, accounts, data }: Instruction, config: string, ctx: Context): ReadResult {
  const r = new Reader(data);
  const tag = r.u8();
  switch (tag) {
    case 7:
    case 13: {
      r.take(32);
      const side = r.u8();
      const spend = r.uint(8);
      const minimum = r.uint(8);
      const allowance = r.uint(8);
      if (side > 1 || accounts.length !== 12) return null;
      const [orderConfig, payer, owner, , , base, quote, , output] = accounts as string[];
      if (orderConfig !== config || payer !== ctx.me || owner !== ctx.me) return null;
      const [sell, buy] = side === 0 ? [quote!, base!] : [base!, quote!];
      const [from, to] = [known(sell, ctx), known(buy, ctx)];
      if (!from || !to) return null;
      const spot = tag === 13 ? readSpotFee(r, program, spend, sell, ctx) : null;
      if (!r.done() || (tag === 13 && !spot)) return null;
      // Escrow already includes the fee. Only a fill pays it from that balance.
      const spotNote = spot ? ` On fill, the swap fee of ${spot.amount.text} ${from.symbol} (${spot.rate}) comes from the held ${from.symbol}.` : "";
      const pay = amountIn(spend, sell, ctx);
      const get: PreviewAmount = { ...amountIn(minimum, buy, ctx), bound: "min", later: "later" };
      const step = exchange({ title: `Place an order to swap ${from.symbol} for ${to.symbol}`, pay, get, getMint: buy, destination: output! }, ctx);
      if (step.tone === "danger") return step;
      const fee = archAmount(allowance);
      return {
        ...step,
        flows: [{ way: "out", amount: pay }, ...(allowance > 0n ? [{ way: "out" as const, amount: fee }] : []), { way: "in", amount: get }],
        note: `Your ${from.symbol} is held until the order fills or you cancel it.${allowance > 0n ? ` So is ${fee.text} ARCH, which pays for filling it.` : ""}${spotNote} ${ALSO_DEPOSIT}`,
      };
    }
    case 8: {
      if (!r.done() || accounts.length !== 10) return null;
      const [payer, owner, , , mint, destination] = accounts as string[];
      const token = known(mint!, ctx);
      if (payer !== ctx.me || owner !== ctx.me || !token || !isMyTokenAccount(destination!, mint!, ctx)) return null;
      return {
        title: "Cancel a limit order",
        tone: "in",
        amount: openAmount(`The ${token.symbol} left in it`, token),
        rows: [],
        note: "The ARCH set aside for filling it goes back to whoever paid it.",
      };
    }
    default:
      return null;
  }
}

/* ───────────── Vaults ───────────── */

const VAULT_PRICE_SCALE = 1n << 64n;

/** arch-vaults `Mint`, `Redeem` and `Cancel`. */
function readVaultStep({ program, accounts, data }: Instruction, vaultAssets: Record<string, string>, ctx: Context): ReadResult {
  const r = new Reader(data);
  const vaultOf = (share: string) => pda(program, ascii("vault"), bytesOf(share));
  const isVault = (vault: string, asset: string, share: string) => {
    const paidIn = vaultAssets[bytesToHex(bytesOf(share))];
    return paidIn !== undefined && b58(paidIn) === asset && vault === vaultOf(share);
  };
  switch (bytesToHex(r.take(8))) {
    case "3339e12fb69289a6": {
      const spend = r.uint(8);
      const minimum = r.uint(8);
      if (!r.done() || accounts.length !== 12) return null;
      const [depositor, vault, asset, share, , , destination] = accounts as [string, string, string, string, string, string, string];
      if (depositor !== ctx.me || !isVault(vault, asset, share)) return null;
      const pay = amountIn(spend, asset, ctx);
      const get: PreviewAmount = { ...amountIn(minimum, share, ctx), bound: "min" };
      return exchange({ title: `Swap ${pay.symbol} for ${get.symbol}`, pay, get, getMint: share, destination }, ctx);
    }
    case "b80c569546c461e1": {
      const shares = r.uint(8);
      const minPrice = r.uint(16);
      const nowOrNever = r.bool();
      if (!r.done() || accounts.length !== 16) return null;
      const [redeemer, vault, asset, share, , , , , destination, sharesBack] = accounts as string[];
      if (redeemer !== ctx.me || !isVault(vault!, asset!, share!) || !isMyTokenAccount(sharesBack!, share!, ctx)) return null;
      const pay = amountIn(shares, share!, ctx);
      // The vault refuses a payout below `minPrice` a share, so this is the least that passes.
      const minimum = (shares * minPrice + VAULT_PRICE_SCALE - 1n) / VAULT_PRICE_SCALE;
      const get: PreviewAmount = { ...amountIn(minimum, asset!, ctx), bound: "min", ...(nowOrNever ? {} : { later: "now or later" as const }) };
      return exchange(
        {
          title: `Swap ${pay.symbol} for ${get.symbol}`,
          pay,
          get,
          getMint: asset!,
          destination: destination!,
          note: nowOrNever ? undefined : `If the vault is short of cash, it pays you later. If the price is lower than this by then, you get your ${pay.symbol} back instead. ${ALSO_DEPOSIT}`,
        },
        ctx,
      );
    }
    case "e8dbdf29dbecdcbe": {
      if (!r.done() || accounts.length !== 9) return null;
      const [owner, vault, share, , , destination] = accounts as string[];
      const token = known(share!, ctx);
      if (owner !== ctx.me || !token || vault !== vaultOf(share!) || !isMyTokenAccount(destination!, share!, ctx)) return null;
      return {
        title: `Cancel your ${token.symbol} withdrawal`,
        tone: "in",
        amount: openAmount(`The ${token.symbol} in the queue`, token),
        rows: [],
      };
    }
    default:
      return null;
  }
}

/* ───────────── Lending ───────────── */

const MAX_U64 = (1n << 64n) - 1n;

/** How many of a wallet's numbered lending accounts are recognised. Arch Prime counts up from 0. */
const LENDING_ACCOUNTS = 64;

/** clend `initialize_with_seed.rs`: the account's address follows from its owner, its number and the market. */
function numberedLendingAccount(program: string, group: string, owner: string, n: number): string {
  const hash = keccak_256(Uint8Array.from([...ascii("clend_account"), ...u32(n), ...bytesOf(group)]));
  const seed = bytesToHex(hash.slice(0, 8).reverse());
  return bs58.encode(sha256(Uint8Array.from([...bytesOf(owner), ...ascii(seed), ...bytesOf(program)])));
}

/** Anyone can supply to, or repay, any lending account, so whose it is has to be worked out from its address. */
function isMyLendingAccount(account: string, program: string, group: string, { me, network, openedLending }: Context): boolean {
  if (openedLending.has(account)) return true;
  if (account === pda(program, ascii("clend_account"), bytesOf(group), bytesOf(me), u32(0))) return true;
  const { bitcoinBridge, bridge } = DEPLOYMENTS[network];
  // Both bridges used to open one for whoever deposited straight into lending.
  const target = [bytesOf(program), bytesOf(group), bytesOf(me)];
  const lendAccount = ascii("lend-account");
  if (account === pda(b58(bitcoinBridge.program), lendAccount, bytesOf(bitcoinBridgeConfig(network)), ...target)) return true;
  if (bridge && account === pda(b58(bridge), lendAccount, ...target)) return true;
  for (let n = 0; n < LENDING_ACCOUNTS; n++) {
    if (account === numberedLendingAccount(program, group, me, n)) return true;
  }
  return false;
}

/** Arch Lend (clend), Anchor discriminators. Withdrawing and borrowing need the account owner's signature, but pay whoever they are told to. */
function readLendingStep({ program, accounts, data }: Instruction, group: string, ctx: Context): ReadResult {
  const r = new Reader(data);
  const kind = bytesToHex(r.take(8));
  const { me } = ctx;
  const tokenOfBank = (bank: string) =>
    listKnownTokens(ctx.network).find((token) => pda(program, ascii("bank"), bytesOf(group), bytesOf(token.mintBase58)) === bank) ?? null;

  switch (kind) {
    // Opening an account, by number or at its own address.
    case "78be51f58bfbcc7b":
    case "31f1abc0278ab837": {
      r.uint(4);
      if (!r.done() || accounts.length !== 5 || accounts[0] !== group || accounts[2] !== me) return null;
      ctx.openedLending.add(accounts[1]!);
      return { title: "Open a lending account", tone: "neutral", rows: [], note: `It takes ${DEPOSIT}` };
    }
    // A flash loan's start and end only put off the check that the loan is covered until all the steps are done.
    case "0e8321dc51bab46b":
      r.uint(8);
      return r.done() && accounts.length === 2 && accounts[1] === me ? HOUSEKEEPING : null;
    case "697cc96a9902089c":
      return r.done() && accounts.length >= 3 && accounts[1] === me && accounts[2] === group ? HOUSEKEEPING : null;
    // Supply and repay.
    case "ab5eeb675240d48c":
    case "4fd1acb1de33ad97": {
      const repay = kind === "4fd1acb1de33ad97";
      const units = r.uint(8);
      const all = repay && r.bool() && r.bool();
      const upTo = r.bool();
      if (!r.done() || accounts.length !== 7 || accounts[0] !== group || accounts[2] !== me) return null;
      const token = tokenOfBank(accounts[3]!);
      if (!token) return null;
      const mine = isMyLendingAccount(accounts[1]!, program, group, ctx);
      const amount: PreviewAmount = all
        ? openAmount(`All the ${token.symbol} ${mine ? "you owe" : "that account owes"}`, token)
        : upTo && units === MAX_U64
          ? openAmount(`All the ${token.symbol} in your wallet`, token)
          : { ...amountIn(units, token.mintBase58, ctx), ...(upTo ? { bound: "max" as const } : {}) };
      if (!mine) {
        return {
          title: repay ? `Pay back someone else's ${token.symbol} loan` : `Put ${token.symbol} in someone else's lending account`,
          tone: "danger",
          amount,
          flows: [{ way: "out", amount }],
          rows: [{ label: "Lending account", address: accounts[1]! }],
          note: "The wallet can't tell that this lending account is yours.",
        };
      }
      return { title: repay ? `Pay back ${token.symbol}` : `Supply ${token.symbol} to lending`, tone: "out", amount, rows: [] };
    }
    // Withdraw and borrow.
    case "24484a13d2d2c0c0":
    case "047e74353005d41f": {
      const borrow = kind === "047e74353005d41f";
      const units = r.uint(8);
      const all = !borrow && r.bool() && r.bool();
      // The accounts after the eighth are the prices the program checks.
      if (!r.done() || accounts.length < 8 || accounts[0] !== group || accounts[2] !== me) return null;
      const token = tokenOfBank(accounts[3]!);
      if (!token) return null;
      const amount = all ? openAmount(`All the ${token.symbol} you supplied`, token) : amountIn(units, token.mintBase58, ctx);
      const title = borrow ? `Borrow ${token.symbol}` : `Withdraw ${token.symbol} from lending`;
      // The market can add a fee to the debt. Its rate is a setting on chain.
      const debt: Flow[] = borrow ? [{ way: "debt", amount: { ...amount, bound: "min" } }] : [];
      const note = borrow ? "You will owe this, any fee the market adds, and interest." : undefined;
      if (!isMyTokenAccount(accounts[4]!, token.mintBase58, ctx)) {
        const step = paidToSomeoneElse(title, amount, accounts[4]!);
        return { ...step, flows: [...step.flows!, ...debt], note };
      }
      return { title, tone: "in", amount, flows: [{ way: "in", amount }, ...debt], rows: [], note };
    }
    default:
      return null;
  }
}

/* ───────────── Perps ───────────── */

const NO_KEY = SYSTEM_PROGRAM;

/** arch-prime `perps/program/src/processor.rs`. */
function readPerpsStep({ program, accounts, data }: Instruction, { exchange: exchangeHex, cash }: Deployment["perps"], ctx: Context): ReadResult {
  const r = new Reader(data);
  const { me } = ctx;
  const exchangeKey = b58(exchangeHex);
  const ownAccount = pda(program, ascii("account"), bytesOf(exchangeKey), bytesOf(me));
  /** The vault an amount moves through says which token it is. */
  const tokenOfVault = (vault: string, collateral: boolean) =>
    collateral
      ? (listKnownTokens(ctx.network).find((token) => pda(program, ascii("collateral"), bytesOf(exchangeKey), bytesOf(token.mintBase58)) === vault) ?? null)
      : vault === pda(program, ascii("vault"), bytesOf(exchangeKey))
        ? lookupKnownToken(cash, ctx.network)
        : null;

  const kind = r.u8();
  switch (kind) {
    case 2: {
      const owner = r.key();
      if (!r.done() || accounts.length !== 4 || accounts[1] !== exchangeKey || owner !== me || accounts[2] !== ownAccount) return null;
      return { title: "Open a perps account", tone: "neutral", rows: [], note: `It takes ${DEPOSIT}` };
    }
    case 3: {
      const agent = r.key();
      const until = BigInt.asIntN(64, r.uint(8));
      if (!r.done() || accounts.length !== 3 || accounts[0] !== me || accounts[1] !== exchangeKey || accounts[2] !== ownAccount) return null;
      if (agent === NO_KEY) return { title: "Remove the key that trades perps for you", tone: "neutral", rows: [] };
      return {
        title: "Let a key trade perps for you",
        tone: "danger",
        rows: [{ label: "Trading key", address: agent }],
        note: `It can open and close trades with your perps collateral ${untilDay(until)}, without asking you. It can't withdraw.`,
      };
    }
    case 4:
    case 11: {
      const units = r.uint(8);
      if (!r.done() || accounts.length !== (kind === 4 ? 6 : 7) || accounts[0] !== me || accounts[1] !== exchangeKey) return null;
      const token = tokenOfVault(accounts[3]!, kind === 11);
      if (!token) return null;
      const amount = amountIn(units, token.mintBase58, ctx);
      if (accounts[2] !== ownAccount) {
        return {
          title: `Put ${token.symbol} in someone else's perps account`,
          tone: "danger",
          amount,
          flows: [{ way: "out", amount }],
          rows: [{ label: "Perps account", address: accounts[2]! }],
        };
      }
      return { title: `Add ${token.symbol} to your perps account`, tone: "out", amount, rows: [], note: kind === 11 ? `The first time you add a coin, it also takes ${DEPOSIT}` : undefined };
    }
    case 5:
    case 12: {
      const units = r.uint(8);
      r.uint(8);
      if (!r.done() || accounts.length !== 8 || accounts[0] !== me || accounts[2] !== exchangeKey) return null;
      const token = tokenOfVault(accounts[4]!, kind === 12);
      if (!token) return null;
      const amount = amountIn(units, token.mintBase58, ctx);
      const title = `Withdraw ${token.symbol} from perps`;
      return isMyTokenAccount(accounts[6]!, token.mintBase58, ctx) ? { title, tone: "in", amount, rows: [] } : paidToSomeoneElse(title, amount, accounts[6]!);
    }
    default:
      return null;
  }
}

function untilDay(seconds: bigint): string {
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime()) ? "for good" : `until ${date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`;
}

/* ───────────── Names ───────────── */

/** The registry's own number for each network, a seed of its settings (arch-prime `packages/sdk/src/names/pda.ts`). */
const NAME_REGISTRY: Record<NetworkId, number> = { mainnet: 1, testnet4: 2 };
const MAX_NAME_YEARS = 10n;

/** Who is paid, and how much, is in the registry's fee table, so a step may only name the real one. */
function nameSetting(program: string, setting: "config" | "pricing", network: NetworkId): string {
  const namespace = sha256(ascii("arch-name-service:namespace:v1\0.arch"));
  return pda(program, ascii(`ans:${setting}:v1`), u32(NAME_REGISTRY[network]), namespace);
}

/** arch-name-service `crates/ans-protocol/src/instruction.rs`. */
function readNameStep({ program, accounts, data }: Instruction, ctx: Context): ReadResult {
  const r = new Reader(data);
  const kind = r.u8();
  if (accounts[0] !== ctx.me || accounts[1] !== nameSetting(program, "config", ctx.network)) return null;
  if (kind === 1) {
    const label = new TextDecoder().decode(r.take(r.count()));
    const years = r.uint(8) || 1n;
    // Five accounts when the name is free of charge, nine when it is paid for.
    if (!r.done() || !/^[a-z0-9-]+$/.test(label) || (accounts.length !== 5 && accounts.length !== 9)) return null;
    if (years > MAX_NAME_YEARS || accounts[4] !== nameSetting(program, "pricing", ctx.network)) return null;
    const name = `${label}.arch`;
    ctx.registeredNames.set(bytesToHex(sha256(ascii(`arch-name-service:name-hash:v1\0${name}`))), name);
    const title = `Register ${name} for ${years} ${years === 1n ? "year" : "years"}`;
    if (accounts.length === 5) return { title, tone: "neutral", rows: [] };
    const token = known(accounts[7]!, ctx);
    if (!token || accounts[8] !== TOKEN_PROGRAM) return null;
    return {
      title,
      tone: "out",
      amount: openAmount(`The name's price in ${token.symbol}`, token),
      rows: [],
      note: "The name service sets the price. The transaction doesn't state it.",
    };
  }
  if (kind === 6) {
    const hash = bytesToHex(r.take(32));
    if (!r.done() || accounts.length !== 5) return null;
    const name = ctx.registeredNames.get(hash);
    return {
      title: name ? `Show ${name} as your name` : "Change the name shown for your account",
      tone: "neutral",
      rows: name ? [] : [{ label: "Name record", address: accounts[2]! }],
    };
  }
  return null;
}

/* ───────────── Withdrawals off Arch ───────────── */

function bitcoinBridgeConfig(network: NetworkId): string {
  const { program, mint, initialAdmin } = DEPLOYMENTS[network].bitcoinBridge;
  return pda(b58(program), ascii("bridge"), hexToBytes(mint), hexToBytes(initialAdmin));
}

/** btc-wrapper `Withdraw::Initialize`. */
function readBitcoinBridgeStep({ accounts, data }: Instruction, mintHex: string, ctx: Context): ReadResult {
  const r = new Reader(data);
  if (r.u8() !== 2 || r.u8() !== 0) return null;
  r.uint(8);
  const sats = r.uint(8);
  const script = r.take(r.count());
  if (!r.done() || accounts.length !== 11) return null;
  const [user, config, mint, source] = accounts as string[];
  if (user !== ctx.me || config !== bitcoinBridgeConfig(ctx.network) || mint !== b58(mintHex) || !isMyTokenAccount(source!, mint, ctx)) return null;
  const chain = ctx.network === "mainnet" ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
  const amount = amountIn(sats, mint, ctx);
  return {
    title: `Withdraw ${amount.symbol} to Bitcoin`,
    tone: "out",
    amount,
    rows: [{ label: "To Bitcoin address", address: bitcoin.address.fromOutputScript(script, chain) }],
    note: `The bridge takes its fee out of this before paying the address. ${ALSO_DEPOSIT}`,
  };
}

/** Where each of ausd-bridge's routes pays out. A route's number is never given to another chain. */
const BRIDGE_ROUTES: Record<number, string> = {
  1: "Ethereum", 2: "Base", 3: "HyperEVM", 4: "Ethereum", 5: "Base", 6: "Ethereum", 7: "Ethereum", 8: "Ethereum", 9: "Ethereum", 10: "Ethereum",
  11: "Ethereum", 13: "Ethereum", 14: "BNB Smart Chain", 15: "Solana", 16: "Solana", 17: "Solana", 18: "Solana", 19: "Solana", 20: "Arbitrum One", 21: "Ethereum",
  22: "Bitcoin", 23: "HyperEVM",
};

/** ausd-bridge `crates/bitcoin-route`: the script's length, the script, then zeros up to 35 bytes. */
function bitcoinDestination(field: Uint8Array): string {
  const script = field.subarray(1, 1 + field[0]!);
  if (field.length !== 35 || field[0]! > 34 || field.subarray(1 + field[0]!).some((byte) => byte !== 0)) throw new Error("Not a Bitcoin address.");
  return bitcoin.address.fromOutputScript(script, bitcoin.networks.bitcoin);
}

/** EIP-55, so it can be compared with the address in another wallet letter by letter. */
function evmAddress(bytes: Uint8Array): string {
  const hex = bytesToHex(bytes);
  const hash = bytesToHex(keccak_256(ascii(hex)));
  return `0x${[...hex].map((c, i) => (parseInt(hash[i]!, 16) >= 8 ? c.toUpperCase() : c)).join("")}`;
}

/** ausd-bridge `RequestWithdrawal`. */
function readBridgeStep({ accounts, data }: Instruction, ctx: Context): ReadResult {
  const r = new Reader(data);
  const kind = r.u8();
  // A sale settled by the treasury: it issues the tokens bought straight to the buyer.
  if (kind === 21) {
    r.take(32);
    const units = r.uint(8);
    const recipient = r.key();
    if (!r.done() || accounts.length !== 11 || recipient !== ctx.me || accounts[0] === ctx.me) return null;
    const token = known(accounts[4]!, ctx);
    if (!token || !isMyTokenAccount(accounts[7]!, accounts[4]!, ctx)) return null;
    return { title: `Receive ${token.symbol}`, tone: "in", amount: amountIn(units, accounts[4]!, ctx), rows: [{ label: "From", address: accounts[0]! }] };
  }
  if (kind !== 19) return null;
  const units = r.uint(8);
  const route = Number(r.uint(4));
  const length = r.u8();
  const field = r.take(64);
  r.uint(8);
  if (!r.done() || accounts.length !== 11 || length < 1 || length > 64 || field.subarray(length).some((byte) => byte !== 0)) return null;
  const mint = accounts[7]!;
  const token = known(mint, ctx);
  if (accounts[0] !== ctx.me || accounts[1] !== ctx.me || !token || !isMyTokenAccount(accounts[8]!, mint, ctx)) return null;
  const chain = BRIDGE_ROUTES[route];
  const destination = field.subarray(0, length);
  return {
    title: `Withdraw ${token.symbol} to ${chain ?? "another chain"}`,
    tone: "out",
    amount: amountIn(units, mint, ctx),
    rows: [
      {
        label: chain ? `To ${chain} address` : "To address",
        address: chain === "Bitcoin" ? bitcoinDestination(destination) : length === 20 ? evmAddress(destination) : length === 32 ? bs58.encode(destination) : bytesToHex(destination),
      },
    ],
    note: `The bridge takes its fee out of this before paying the address.${chain ? "" : ` The wallet doesn't know which chain route ${route} pays out on.`} ${ALSO_DEPOSIT}`,
  };
}

/* ───────────── Dispatch ───────────── */

type StepReader = (instruction: Instruction, ctx: Context) => ReadResult;

function readersOf(d: Deployment): Map<string, { name: string; read: StepReader }> {
  const limitOrder: StepReader = (ix, ctx) => readLimitOrderStep(ix, b58(d.limitOrders.config), ctx);
  const entries: [string, string, StepReader][] = [
    [d.limitOrders.program, "Arch Prime limit orders", limitOrder],
    [d.marketMaker, "Arch Prime market maker", (ix, ctx) => readMarketMakerStep(ix, ctx) ?? (d.marketMaker === d.limitOrders.program ? limitOrder(ix, ctx) : null)],
    [d.swapPool, "Arch Prime swap pool", readPoolStep],
    [d.router, "Arch Prime swap router", readRouterStep],
    [d.vaults, "Arch Prime vaults", (ix, ctx) => readVaultStep(ix, d.vaultAssets, ctx)],
    ...d.lending.map(({ program, group }): [string, string, StepReader] => [program, "Arch Prime lending", (ix, ctx) => readLendingStep(ix, b58(group), ctx)]),
    [d.perps.program, "Arch Prime perps", (ix, ctx) => readPerpsStep(ix, d.perps, ctx)],
    [d.names, "the Arch name service", readNameStep],
    [d.bitcoinBridge.program, "the Bitcoin bridge", (ix, ctx) => readBitcoinBridgeStep(ix, d.bitcoinBridge.mint, ctx)],
    ...(d.bridge ? [[d.bridge, "the Arch bridge", readBridgeStep] as [string, string, StepReader]] : []),
  ];
  return new Map(entries.map(([program, name, read]) => [b58(program), { name, read }]));
}

const READERS: Record<NetworkId, ReturnType<typeof readersOf>> = {
  mainnet: readersOf(DEPLOYMENTS.mainnet),
  testnet4: readersOf(DEPLOYMENTS.testnet4),
};

/** Whether `account` is where Arch Prime's market maker takes payment in `mint`, in a sale it settles itself. */
export function isMarketMakerAccount(network: NetworkId, account: string, mint: string): boolean {
  const { marketMaker, limitOrders } = DEPLOYMENTS[network];
  // Its settings are the ones limit orders use, except on Testnet, where it settles no sales.
  return marketMaker === limitOrders.program && account === pda(b58(marketMaker), ascii("vault"), hexToBytes(limitOrders.config), bytesOf(mint));
}

/** What to call a program of Arch Prime's, so a step the wallet can't read at least says whose it is. */
export function primeProgramName(network: NetworkId, program: string): string | null {
  return READERS[network].get(program)?.name ?? null;
}

/** Null for any other program, and for a step that isn't exactly one of the shapes above. Throws on data cut short. */
export function readPrimeStep(instruction: Instruction, ctx: Context): ReadResult {
  return READERS[ctx.network].get(instruction.program)?.read(instruction, ctx) ?? null;
}
