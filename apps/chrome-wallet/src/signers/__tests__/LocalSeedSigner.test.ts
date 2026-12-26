import { describe, it, expect, vi } from "vitest";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { LocalSeedSigner } from "../LocalSeedSigner";
import { signerForAccount } from "../Signer";
import { keystore } from "../../crypto/keystore";
import { deriveLocalTaprootAccount } from "../../crypto/local-seed";
import { ensureSigningSessionForAccount } from "../../session/ensure-signing-session";
import { DEFAULT_STATE, type WalletAccount } from "../../state/types";
import { provideVault } from "../../state/vault-client";
import { walletVault } from "../../state/wallet-vault";
import { computeBip322ToSignTaprootSighash, hexToBytes } from "../../utils/bip322";

bitcoin.initEccLib(ecc);
provideVault(walletVault);

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function localAccount(): WalletAccount {
  const derived = deriveLocalTaprootAccount(TEST_MNEMONIC, "testnet4");
  return {
    id: "local-1",
    label: "Seed Wallet",
    btcAddress: derived.btcAddress,
    publicKeyHex: derived.publicKeyHex,
    archAddress: derived.archAddress,
    kind: "local",
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "seed",
    createdAt: 0,
  };
}

describe("LocalSeedSigner", () => {
  it("signerForAccount returns LocalSeedSigner for kind === 'local'", () => {
    const signer = signerForAccount(localAccount());
    expect(signer).toBeInstanceOf(LocalSeedSigner);
    expect(signer.kind).toBe("local");
  });

  it("ensureSigningSessionForAccount is a no-op for local accounts", async () => {
    await expect(
      ensureSigningSessionForAccount(localAccount()),
    ).resolves.toBeUndefined();
  });

  it("signs Arch payload, Arch message hash, and PSBT locally", async () => {
    const acct = localAccount();
    const signer = new LocalSeedSigner(acct);
    vi.spyOn(keystore, "read").mockResolvedValue({
      ...DEFAULT_STATE,
      network: "testnet4",
      accounts: [acct],
      localSeeds: { [acct.id]: TEST_MNEMONIC },
    });

    const payloadRes = await signer.signArchPayload({
      signingRequestId: "req-1",
      payloadHex: "cd".repeat(32),
    });
    expect(payloadRes.signature64Hex).toHaveLength(128);

    const msgRes = await signer.signArchMessageHash({
      messageHashHex: "22".repeat(32),
    });
    const sighash = computeBip322ToSignTaprootSighash({ signerAddress: acct.btcAddress, message: "22".repeat(32) });
    const outputKey = bitcoin.address.fromBech32(acct.btcAddress).data;
    expect(ecc.verifySchnorr(sighash, outputKey, hexToBytes(msgRes.signature64Hex))).toBe(true);

    const script = bitcoin.address.toOutputScript(
      acct.btcAddress,
      bitcoin.networks.testnet,
    );
    const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet });
    psbt.addInput({
      hash: "00".repeat(32),
      index: 0,
      witnessUtxo: { script, value: 25_000n },
    });
    psbt.addOutput({ address: acct.btcAddress, value: 24_000n });

    const psbtRes = await signer.signPsbt({ psbtHex: psbt.toHex() });
    const signed = bitcoin.Psbt.fromHex(psbtRes.signedPsbtHex);
    expect(signed.data.inputs[0]?.tapKeySig).toHaveLength(64);
  });
});
