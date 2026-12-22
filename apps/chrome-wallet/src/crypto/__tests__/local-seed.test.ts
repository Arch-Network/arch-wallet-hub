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
import { reEncodeTaprootAddress } from "../../utils/addressNetwork";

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
    const sigHex = signLocalArchPayload(TEST_MNEMONIC, acct.btcAddress, digestHex);
    expect(sigHex).toHaveLength(128);

    const outputKey = bitcoin.address.fromBech32(acct.btcAddress).data;
    expect(
      ecc.verifySchnorr(hexToBytes(digestHex), outputKey, hexToBytes(sigHex)),
    ).toBe(true);
  });

  it("rejects non-32-byte payload in signLocalArchPayload", () => {
    const { btcAddress } = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    expect(() =>
      signLocalArchPayload(TEST_MNEMONIC, btcAddress, "aabb"),
    ).toThrow("expected 32-byte digest");
  });

  it("signs an Arch message hash via BIP-322 Taproot sighash", () => {
    const acct = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
    const messageHashHex = "11".repeat(32);
    const sigHex = signLocalArchMessageHash(
      TEST_MNEMONIC,
      acct.btcAddress,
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

    const signedHex = await signLocalPsbt(TEST_MNEMONIC, psbt.toHex());
    const signed = bitcoin.Psbt.fromHex(signedHex);
    expect(signed.data.inputs[0]?.tapKeySig).toHaveLength(64);
    signed.finalizeAllInputs();
    const tx = signed.extractTransaction();
    expect(tx.ins[0]?.witness).toHaveLength(1);
    expect(tx.ins[0]?.witness[0]).toHaveLength(64);
  });
});

describe("signing for the address, not the selected network", () => {
  const mainnet = deriveLocalTaprootAccount(TEST_MNEMONIC, "mainnet");
  const testnet = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
  /** What builds up to 0.10.3 showed as this phrase's mainnet address. */
  const legacyMainnet = reEncodeTaprootAddress(testnet.btcAddress, "mainnet");
  const OTHER_WALLET = "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0";
  const outputKey = (address: string) => bitcoin.address.fromBech32(address).data;

  function mainnetPsbt(addresses: string[]): bitcoin.Psbt {
    const psbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
    addresses.forEach((address, index) =>
      psbt.addInput({
        hash: "11".repeat(32),
        index,
        witnessUtxo: { script: bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin), value: 50_000n },
      }),
    );
    psbt.addOutput({ address: mainnet.btcAddress, value: 40_000n });
    return psbt;
  }

  /** Checks the final witness the way a node would: against the output key of the script it spends. */
  function witnessIsValid(tx: bitcoin.Transaction, psbt: bitcoin.Psbt, input: number): boolean {
    const spent = psbt.data.inputs.map((i) => i.witnessUtxo!);
    const sighash = tx.hashForWitnessV1(
      input,
      spent.map((u) => u.script),
      spent.map((u) => u.value),
      bitcoin.Transaction.SIGHASH_DEFAULT,
    );
    return ecc.verifySchnorr(sighash, spent[input]!.script.subarray(2), tx.ins[input]!.witness[0]!);
  }

  it("the legacy address differs from the standard one", () => {
    expect(legacyMainnet).toBe("bc1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqgga2ca");
    expect(mainnet.btcAddress).not.toBe(legacyMainnet);
  });

  it("spends standard and legacy mainnet inputs, even in one transaction", async () => {
    const psbt = mainnetPsbt([mainnet.btcAddress, legacyMainnet]);
    const signed = bitcoin.Psbt.fromHex(await signLocalPsbt(TEST_MNEMONIC, psbt.toHex()), {
      network: bitcoin.networks.bitcoin,
    });
    const tx = signed.clone().finalizeAllInputs().extractTransaction();
    expect(witnessIsValid(tx, signed, 0)).toBe(true);
    expect(witnessIsValid(tx, signed, 1)).toBe(true);
  });

  it("refuses an input neither path controls, and leaves it alone when not asked to sign it", async () => {
    const psbt = mainnetPsbt([mainnet.btcAddress, OTHER_WALLET]);
    await expect(signLocalPsbt(TEST_MNEMONIC, psbt.toHex())).rejects.toThrow("doesn't control");
    const signed = bitcoin.Psbt.fromHex(await signLocalPsbt(TEST_MNEMONIC, psbt.toHex(), [0]));
    expect(signed.data.inputs[0]?.tapKeySig).toHaveLength(64);
    expect(signed.data.inputs[1]?.tapKeySig).toBeUndefined();
  });

  it.each([
    ["standard mainnet", mainnet.btcAddress],
    ["legacy mainnet", legacyMainnet],
    ["testnet4", testnet.btcAddress],
  ])("signs Arch payloads and message hashes with the %s key", (_name, address) => {
    const digest = "ab".repeat(32);
    const payloadSig = signLocalArchPayload(TEST_MNEMONIC, address, digest);
    expect(ecc.verifySchnorr(hexToBytes(digest), outputKey(address), hexToBytes(payloadSig))).toBe(true);

    const hashSig = signLocalArchMessageHash(TEST_MNEMONIC, address, digest);
    const sighash = computeBip322ToSignTaprootSighash({ signerAddress: address, message: digest });
    expect(ecc.verifySchnorr(sighash, outputKey(address), hexToBytes(hashSig))).toBe(true);
  });

  it("refuses to sign for an address the phrase doesn't control", () => {
    expect(() => signLocalArchPayload(TEST_MNEMONIC, OTHER_WALLET, "ab".repeat(32))).toThrow("doesn't control");
  });
});
