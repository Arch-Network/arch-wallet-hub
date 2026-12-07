import { describe, it, expect } from "vitest";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import {
  generateMnemonic12,
  validateMnemonicPhrase,
  normalizeMnemonicPhrase,
  deriveLocalTaprootAccount,
  signLocalArchPayload,
  signLocalArchMessageHash,
  signLocalPsbt,
} from "../local-seed";
import { hexToBytes, computeBip322ToSignTaprootSighash } from "../../utils/bip322";
import { deriveArchAccountAddress } from "../../utils/sdk";

bitcoin.initEccLib(ecc);

// Standard BIP-86 test vector mnemonic
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("local-seed", () => {
  it("generates a valid 12-word BIP-39 mnemonic", () => {
    const phrase = generateMnemonic12();
    expect(phrase.split(" ")).toHaveLength(12);
    expect(validateMnemonicPhrase(phrase)).toBe(true);
  });

  it("validates and normalizes mnemonic phrases", () => {
    expect(validateMnemonicPhrase(TEST_MNEMONIC)).toBe(true);
    expect(validateMnemonicPhrase("  ABANDON   abandon " + TEST_MNEMONIC.split(" ").slice(2).join(" ") + "  ")).toBe(true);
    expect(normalizeMnemonicPhrase("  FOO   Bar\nBaz ")).toBe("foo bar baz");
    expect(validateMnemonicPhrase("")).toBe(false);
    expect(validateMnemonicPhrase("not a valid mnemonic phrase at all")).toBe(false);
    expect(validateMnemonicPhrase("abandon abandon abandon")).toBe(false);
  });

  it("derives canonical BIP-86 mainnet Taproot address (BIP-86 vector)", () => {
    // BIP-86 official test vector for m/86'/0'/0'/0/0
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "mainnet");
    expect(acct.btcAddress).toBe(
      "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
    );
    expect(acct.publicKeyHex).toHaveLength(66);
    expect(acct.archAddress).toBe(deriveArchAccountAddress(acct.publicKeyHex));
  });

  it("derives canonical BIP-86 testnet4 Taproot address", () => {
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    expect(acct.btcAddress.startsWith("tb1p")).toBe(true);
    expect(acct.publicKeyHex).toHaveLength(66);
    expect(acct.archAddress).toBe(deriveArchAccountAddress(acct.publicKeyHex));
  });

  it("signs a raw 32-byte Arch payload with BIP-340 Schnorr verifiable against the P2TR output key", () => {
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    const digestHex = "ab".repeat(32);
    const sigHex = signLocalArchPayload(TEST_MNEMONIC, "testnet4", digestHex);
    expect(sigHex).toHaveLength(128);

    const outputKey = bitcoin.address.fromBech32(acct.btcAddress).data;
    expect(
      ecc.verifySchnorr(hexToBytes(digestHex), outputKey, hexToBytes(sigHex)),
    ).toBe(true);
  });

  it("rejects non-32-byte payload in signLocalArchPayload", () => {
    expect(() =>
      signLocalArchPayload(TEST_MNEMONIC, "testnet4", "aabb"),
    ).toThrow("expected 32-byte digest");
  });

  it("signs an Arch message hash via BIP-322 Taproot sighash", () => {
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    const messageHashHex = "11".repeat(32);
    const sigHex = signLocalArchMessageHash(
      TEST_MNEMONIC,
      "testnet4",
      messageHashHex,
    );
    expect(sigHex).toHaveLength(128);

    const sighash = computeBip322ToSignTaprootSighash({
      signerAddress: acct.btcAddress,
      message: messageHashHex,
    });
    const outputKey = bitcoin.address.fromBech32(acct.btcAddress).data;
    expect(ecc.verifySchnorr(sighash, outputKey, hexToBytes(sigHex))).toBe(true);
  });

  it("signs a P2TR PSBT locally and produces a finalizable transaction", async () => {
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    const script = bitcoin.address.toOutputScript(
      acct.btcAddress,
      bitcoin.networks.testnet,
    );

    const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet });
    psbt.addInput({
      hash: "00".repeat(32),
      index: 0,
      witnessUtxo: {
        script,
        value: 50_000n,
      },
    });
    psbt.addOutput({
      address: acct.btcAddress,
      value: 49_000n,
    });

    const signedHex = await signLocalPsbt(
      TEST_MNEMONIC,
      "testnet4",
      psbt.toHex(),
    );
    const signed = bitcoin.Psbt.fromHex(signedHex);
    expect(signed.data.inputs[0]?.tapKeySig).toHaveLength(64);
    signed.finalizeAllInputs();
    const tx = signed.extractTransaction();
    expect(tx.ins[0]?.witness).toHaveLength(1);
    expect(tx.ins[0]?.witness[0]).toHaveLength(64);
  });
});
