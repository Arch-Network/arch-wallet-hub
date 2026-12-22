/**
 * LocalSeedSigner -- signs Arch payloads, BIP-322 Arch message hashes,
 * and P2TR PSBTs with the recovery phrase of a seed wallet. The phrase
 * stays in the service worker, which signs and returns the signature.
 *
 * No Turnkey session or Hub round-trip is required. The key is picked by
 * the account address (Arch) or the input's script (PSBT), so a signature
 * always matches the address the user reviewed.
 */
import type { WalletAccount } from "../state/types";
import { vault } from "../state/vault-client";
import { bytesToHex, computeBip322ToSignTaprootSighash } from "../utils/bip322";
import type {
  SignArchMessageHashOptions,
  SignArchOptions,
  SignArchResult,
  SignPsbtOptions,
  SignPsbtResult,
  Signer,
} from "./Signer";

export class LocalSeedSigner implements Signer {
  readonly kind = "local" as const;

  constructor(public account: WalletAccount) {}

  async signArchPayload(opts: SignArchOptions): Promise<SignArchResult> {
    if (!opts.payloadHex) {
      throw new Error("LocalSeedSigner requires payloadHex");
    }
    const { id, btcAddress } = this.account;
    return { signature64Hex: await vault.signLocalArchPayload(id, btcAddress, opts.payloadHex) };
  }

  async signArchMessageHash(
    opts: SignArchMessageHashOptions,
  ): Promise<SignArchResult> {
    const { id, btcAddress } = this.account;
    // The hash as UTF-8 hex, matching Arch validators and SessionStampedSigner.
    const sighash = computeBip322ToSignTaprootSighash({ signerAddress: btcAddress, message: opts.messageHashHex });
    return { signature64Hex: await vault.signLocalArchPayload(id, btcAddress, bytesToHex(sighash)) };
  }

  async signPsbt(opts: SignPsbtOptions): Promise<SignPsbtResult> {
    return { signedPsbtHex: await vault.signLocalPsbt(this.account.id, opts.psbtHex, opts.inputsToSign) };
  }
}
