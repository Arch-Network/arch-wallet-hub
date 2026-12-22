import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import type { ArchMessage } from "../arch-message";
import { bridgeConfigAddress, verifyWithdrawalBuild } from "../withdrawal-message";
import { CUSTODY, USER, withdrawalBuild } from "./bridge-fixtures";

const script = Uint8Array.of(0, 20, ...Array(20).fill(0xaa));
const request = { user: USER, nonce: 3n, amountSats: 20_000, script };
const build = () => withdrawalBuild(USER, 3, 20_000, script);

type Build = ReturnType<typeof build>;
const bridgeCall = (b: Build) => b.message.instructions[2]!;

describe("verifyWithdrawalBuild", () => {
  it("derives the accounts that are live on mainnet", () => {
    expect(bs58.encode(bridgeConfigAddress())).toBe("2zArXCyrUL6X32D3VsTqodhWU7QY27Zhm8DAF1TdqG6K");
    expect(bs58.encode(CUSTODY)).toBe("A9NHyb4MGoxJoe8cYG9gn544ypFucZRdDCmSoNKuLprL");
  });

  it("accepts the withdrawal that was asked for, in any account order", () => {
    expect(verifyWithdrawalBuild(build(), request)).toEqual(build().message);

    const reordered = build();
    const { account_keys: keys, instructions } = reordered.message;
    [keys[1], keys[2]] = [keys[2]!, keys[1]!];
    instructions[2]!.accounts = instructions[2]!.accounts.map((i) => (i === 1 ? 2 : i === 2 ? 1 : i));
    expect(verifyWithdrawalBuild(reordered, request)).toEqual(reordered.message);
  });

  it("drops fields it hasn't checked", () => {
    const extra = build();
    (extra.message as ArchMessage & { note?: string }).note = "x";
    expect(verifyWithdrawalBuild(extra, request)).not.toHaveProperty("note");
  });

  const tampered: Record<string, (b: Build) => void> = {
    "a larger amount": (b) => (bridgeCall(b).data[10] = 99),
    "another nonce": (b) => (bridgeCall(b).data[2] = 4),
    "another Bitcoin destination": (b) => (bridgeCall(b).data[30] = 1),
    "another instruction": (b) => (bridgeCall(b).data[0] = 3),
    "trailing data": (b) => bridgeCall(b).data.push(0),
    "another signer": (b) => (b.message.account_keys[0] = Array(32).fill(5)),
    "a swapped account": (b) => (b.message.account_keys[5] = Array(32).fill(5)),
    "accounts in another order": (b) => bridgeCall(b).accounts.reverse(),
    "an unused account": (b) => b.message.account_keys.splice(6, 0, Array(32).fill(5)),
    "a repeated account": (b) => (b.message.account_keys[12] = b.message.account_keys[11]!),
    "an extra instruction": (b) => b.message.instructions.push({ program_id_index: 6, accounts: [0, 1], data: [2] }),
    "a missing instruction": (b) => b.message.instructions.shift(),
    "another program": (b) => (bridgeCall(b).program_id_index = 9),
    "more signers": (b) => (b.message.header.num_required_signatures = 2),
    "more writable accounts": (b) => (b.message.header.num_readonly_unsigned_accounts = 6),
    "an empty blockhash": (b) => b.message.recent_blockhash.fill(0),
    "an account index out of range": (b) => (bridgeCall(b).accounts[3] = 40),
    "bytes that aren't bytes": (b) => (bridgeCall(b).data[1] = 256),
    "a hold": (b) => (b.execution_held = true),
    "a missing hold flag": (b) => delete (b as Partial<Build>).execution_held,
    "no message": (b) => delete (b as Partial<Build>).message,
  };
  it.each(Object.keys(tampered))("refuses %s", (name) => {
    const changed = build();
    tampered[name]!(changed);
    expect(() => verifyWithdrawalBuild(changed, request)).toThrow("unverified_response");
  });
});
