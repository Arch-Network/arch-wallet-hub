/**
 * The ARCH a transaction built by a site takes from an account, for the
 * site's daily spend cap. The service worker decides this, so it reads the
 * transaction itself rather than trust a page, and without the preview's
 * readers: they need arch-sdk, which background.js has no room for.
 */
import bs58 from "bs58";
import { COMPUTE_BUDGET_PROGRAM } from "../prime/withdrawal-message";
import { ARCH_BASE_FEE_PER_SIGNATURE } from "./arch-fee";
import { parseArchMessage, Reader } from "./arch-message-reader";
import { hexToBytes } from "./hex";
import { ADVANCE_NONCE } from "./nonce-account";

const SYSTEM_PROGRAM = bs58.encode(new Uint8Array(32));
const COMPUTE_BUDGET = bs58.encode(COMPUTE_BUDGET_PROGRAM);
const SYSTEM_TRANSFER = 3;

/**
 * What leaves `archAddress`, network fee included, for a transaction that
 * only sends ARCH. Null for anything else: a step of another kind, even one
 * the preview can read, may cost something other than ARCH.
 * ARCH coming in is not taken off.
 */
export function archSpendLamports(messageHex: string, archAddress: string): bigint | null {
  try {
    const { header, account_keys, instructions } = parseArchMessage(hexToBytes(messageHex));
    const keys = account_keys.map((key) => bs58.encode(Uint8Array.from(key)));
    if (!keys.slice(0, header.num_required_signatures).includes(archAddress)) return null;

    let spent = keys[0] === archAddress ? ARCH_BASE_FEE_PER_SIGNATURE * BigInt(header.num_required_signatures) : 0n;
    let transfers = 0;
    for (const { program_id_index, accounts, data } of instructions) {
      const program = keys[program_id_index];
      if (program === COMPUTE_BUDGET) {
        // Compute limits, the only settings there are.
        if (accounts.length !== 0 || data.length !== 8 || data[0]! > 1 || data[1] || data[2] || data[3]) return null;
        continue;
      }
      if (program !== SYSTEM_PROGRAM) return null;
      const r = new Reader(Uint8Array.from(data));
      const kind = Number(r.uint(4));
      const lamports = kind === SYSTEM_TRANSFER ? r.uint(8) : 0n;
      if ((kind !== SYSTEM_TRANSFER && kind !== ADVANCE_NONCE) || !r.done() || accounts.length !== 2) return null;
      const [first, second] = accounts.map((index) => keys[index]);
      if (first === undefined || second === undefined) return null;
      if (kind === ADVANCE_NONCE) {
        if (second !== archAddress) return null;
        continue;
      }
      transfers++;
      if (first === archAddress && second !== archAddress) spent += lamports;
    }
    return transfers > 0 ? spent : null;
  } catch {
    return null;
  }
}
