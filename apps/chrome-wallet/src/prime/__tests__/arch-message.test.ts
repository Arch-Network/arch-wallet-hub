/** The worker's compact versions must agree with the libraries they stand in for. */
import { PubkeyUtil, SanitizedMessageUtil } from "@arch-network/arch-sdk";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { deriveAssociatedTokenAddress } from "../../utils/associated-token";
import { computeBip322ToSignTaprootSighash } from "../../utils/bip322";
import { extractSchnorrHexFromWalletSignature, schnorrHexToBip322Witness } from "../../utils/bip322-witness";
import { bytesToHex, hexToBytes } from "../../utils/hex";
import { archMessageHashHex, bip322TaprootDigest, programAddress, schnorrFromWallet } from "../arch-message";
import { abtcAddress } from "../withdrawal-message";
import { MINT, SEED_KEYS, USER, USER_HEX, withdrawalBuild } from "./bridge-fixtures";

/** Repeatable "random" keys. */
const keyNumber = (i: number) => hexToBytes(archMessageHashHex(withdrawalBuild(USER, i, i, new Uint8Array(22)).message));

describe("archMessageHashHex", () => {
  it("matches arch-sdk", () => {
    const { message } = withdrawalBuild(USER, 3, 20_000, Uint8Array.of(0, 20, ...Array(20).fill(9)));
    const sdk = SanitizedMessageUtil.hash({
      ...message,
      account_keys: message.account_keys.map((k) => Uint8Array.from(k)),
      recent_blockhash: Uint8Array.from(message.recent_blockhash),
      instructions: message.instructions.map((ix) => ({ ...ix, data: Uint8Array.from(ix.data) })),
    } as never);
    expect(archMessageHashHex(message)).toBe(new TextDecoder().decode(sdk));
  });
});

describe("programAddress", () => {
  it("matches arch-sdk", () => {
    for (let i = 0; i < 20; i++) {
      const [seeds, program] = [[new TextEncoder().encode("escrow"), keyNumber(i)], keyNumber(i + 100)];
      expect(programAddress(seeds, program)).toEqual(Uint8Array.from(PubkeyUtil.findProgramAddress(seeds as never, program)[0]));
    }
    expect(bs58.encode(abtcAddress(USER))).toBe(deriveAssociatedTokenAddress(MINT, USER_HEX));
  });
});

describe("BIP-322", () => {
  it.each([0, 1])("digests like bip322-js with sighash type %i", (sighashType) => {
    for (const { btcAddress } of Object.values(SEED_KEYS)) {
      for (const message of ["", "ab".repeat(32), "aUSD Bridge Authentication\nVersion: 1"]) {
        expect(bytesToHex(bip322TaprootDigest(btcAddress, message, sighashType))).toBe(
          bytesToHex(computeBip322ToSignTaprootSighash({ signerAddress: btcAddress, message, sighashType })),
        );
      }
    }
  });

  it("finds the signature in every shape a linked wallet returns", () => {
    const signature = "5c".repeat(64);
    const withSighash = btoa(String.fromCharCode(1, 65, ...hexToBytes(signature), 1));
    const shapes = [
      schnorrHexToBip322Witness(signature),
      withSighash,
      signature,
      `${signature}01`,
      btoa(String.fromCharCode(...hexToBytes(signature))),
      `0140${signature}`,
    ];
    for (const raw of shapes) {
      expect(bytesToHex(schnorrFromWallet(raw))).toBe(signature);
      expect(bytesToHex(schnorrFromWallet(raw))).toBe(extractSchnorrHexFromWalletSignature(raw));
    }
  });
});
