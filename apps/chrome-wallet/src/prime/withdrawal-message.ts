/**
 * The aBTC bridge program's addresses, and the check that an unsigned
 * withdrawal from its API does exactly what the user asked for and nothing
 * else. The wallet rebuilds the instructions itself and compares.
 *
 * Constants and layouts were read from mainnet accounts, live answers of
 * `/api/deposit/v1/withdrawals/build` and the Arch Prime web client.
 */
import bs58 from "bs58";
import { type ArchMessage, littleEndian, programAddress } from "./arch-message";
import { requireThat } from "./bridge-http";

export const BRIDGE_PROGRAM = bs58.decode("9zvxchMMyBKYzmt4JTeGNFuU9SANUWU1v2UMU9pAkE5n");
const ABTC_MINT = bs58.decode("78s6DsmwRnCYiQDvAKbJoeAbGDa68zifa1cgqTb4tBbM");
const INITIAL_ADMIN = bs58.decode("8gxdp6MFVdjV6s3yGcKB1fk3xjzn6g1ofbCVUsY99wwW");
const APL_PROGRAM = Uint8Array.of(
  6, 221, 246, 225, 185, 234, 132, 65, 44, 16, 184, 223, 2, 28, 16, 15,
  200, 135, 25, 7, 195, 9, 195, 53, 53, 222, 32, 156, 52, 23, 99, 191,
);
const APL_ACCOUNT_PROGRAM = Uint8Array.of(
  140, 151, 35, 17, 132, 146, 123, 119, 181, 241, 128, 17, 143, 204, 104, 52,
  20, 183, 124, 82, 30, 90, 119, 8, 28, 247, 29, 95, 96, 106, 83, 132,
);
export const COMPUTE_BUDGET_PROGRAM = Uint8Array.of(
  3, 6, 70, 111, 229, 33, 23, 50, 255, 236, 173, 186, 114, 195, 155, 231,
  188, 140, 229, 187, 197, 247, 18, 107, 44, 67, 155, 58, 64, 0, 0, 0,
);
const SYSTEM_PROGRAM = new Uint8Array(32);

const utf8 = (text: string) => new TextEncoder().encode(text);
const bridgeAddress = (...seeds: Uint8Array[]) => programAddress(seeds, BRIDGE_PROGRAM);
export const abtcAddress = (owner: Uint8Array) => programAddress([owner, APL_PROGRAM, ABTC_MINT], APL_ACCOUNT_PROGRAM);

export const bridgeConfigAddress = () => bridgeAddress(utf8("bridge"), ABTC_MINT, INITIAL_ADMIN);
const custodyAddress = () => bridgeAddress(utf8("custody"), bridgeConfigAddress());
export const depositVaultAddress = (user: Uint8Array) => bridgeAddress(utf8("deposit-vault"), bridgeConfigAddress(), user);
export const escrowAddress = (user: Uint8Array) => bridgeAddress(utf8("escrow"), bridgeConfigAddress(), user);

export const isAbtcMint = (mint: unknown) => mint === bs58.encode(ABTC_MINT);

export interface WithdrawalRequest {
  user: Uint8Array;
  nonce: bigint;
  amountSats: number;
  /** Output script of the Bitcoin address being paid. */
  script: Uint8Array;
}

/** [program, [account, signer, writable][], data] */
type Instruction = [string, Array<[string, boolean, boolean]>, string];

function expectedInstructions({ user, nonce, amountSats, script }: WithdrawalRequest): Instruction[] {
  const config = bridgeConfigAddress();
  const escrow = escrowAddress(user);
  const id = (key: Uint8Array) => bs58.encode(key);
  const writable = (key: Uint8Array): [string, boolean, boolean] => [id(key), false, true];
  const readonly = (key: Uint8Array): [string, boolean, boolean] => [id(key), false, false];
  return [
    [id(COMPUTE_BUDGET_PROGRAM), [], String([0, 0, 0, 0, 0, 0, 4, 0])],
    [id(COMPUTE_BUDGET_PROGRAM), [], String([1, 0, 0, 0, 192, 92, 21, 0])],
    [
      id(BRIDGE_PROGRAM),
      [
        [id(user), true, true],
        writable(config),
        readonly(ABTC_MINT),
        writable(abtcAddress(user)),
        writable(escrow),
        writable(abtcAddress(escrow)),
        writable(bridgeAddress(utf8("withdrawal"), config, user, Uint8Array.from(littleEndian(nonce, 8)))),
        readonly(SYSTEM_PROGRAM),
        readonly(APL_PROGRAM),
        readonly(APL_ACCOUNT_PROGRAM),
        readonly(custodyAddress()),
      ],
      String([2, 0, ...littleEndian(nonce, 8), ...littleEndian(amountSats, 8), ...littleEndian(script.length, 4), ...script]),
    ],
  ];
}

const isByteArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
const isKey = (value: unknown): value is number[] => isByteArray(value) && value.length === 32;

/** The built message, once it is known to be the withdrawal in `request`. Throws `unverified_response`. */
export function verifyWithdrawalBuild(build: unknown, request: WithdrawalRequest): ArchMessage {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { message, unsigned, quote_is_commitment, execution_held } = build as any;
  requireThat(unsigned === true && quote_is_commitment === false && execution_held === false, null);

  const { header, account_keys: keys, recent_blockhash: blockhash, instructions } = message ?? {};
  requireThat(
    header?.num_required_signatures === 1 &&
      header.num_readonly_signed_accounts === 0 &&
      header.num_readonly_unsigned_accounts === 7 &&
      Array.isArray(keys) &&
      keys.every(isKey) &&
      isKey(blockhash) &&
      blockhash.some(Boolean) &&
      Array.isArray(instructions) &&
      instructions.every((ix) => isByteArray([ix?.program_id_index]) && isByteArray(ix.accounts) && isByteArray(ix.data)),
    null,
  );

  const verified = message as ArchMessage;
  const ids = verified.account_keys.map((key) => bs58.encode(Uint8Array.from(key)));
  const actual = verified.instructions.map(({ program_id_index, accounts, data }): Instruction => [
    ids[program_id_index]!,
    accounts.map((i) => [ids[i]!, i === 0, i < ids.length - 7]),
    String(data),
  ]);
  const used = new Set(verified.instructions.flatMap((ix) => [ix.program_id_index, ...ix.accounts]));
  requireThat(
    JSON.stringify(actual) === JSON.stringify(expectedInstructions(request)) &&
      new Set(ids).size === ids.length &&
      used.size === ids.length,
    null,
  );
  // Rebuilt from the checked fields, so nothing else in the answer is carried along.
  return {
    header: { num_required_signatures: 1, num_readonly_signed_accounts: 0, num_readonly_unsigned_accounts: 7 },
    account_keys: verified.account_keys,
    recent_blockhash: verified.recent_blockhash,
    instructions: verified.instructions.map(({ program_id_index, accounts, data }) => ({ program_id_index, accounts, data })),
  };
}
