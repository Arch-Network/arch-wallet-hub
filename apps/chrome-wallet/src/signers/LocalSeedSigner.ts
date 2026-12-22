/**
 * LocalSeedSigner -- signs Arch payloads, BIP-322 Arch message hashes,
 * and P2TR PSBTs locally using the BIP-39 mnemonic stored inside the
 * encrypted keystore (`AppState.localSeeds[account.id]`).
 *
 * No Turnkey session or Hub round-trip is required. The key is picked by
 * the account address (Arch) or the input's script (PSBT), so a signature
 * always matches the address the user reviewed.
 */
import type { WalletAccount } from "../state/types";
import { walletStore } from "../state/wallet-store";
import {
  signLocalArchMessageHash,
  signLocalArchPayload,
  signLocalPsbt,
} from "../crypto/local-seed";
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

  constructor(
    public account: WalletAccount,
    private readonly readMnemonic?: () => Promise<string>,
  ) {}

  private async resolveMnemonic(): Promise<string> {
    if (this.readMnemonic) {
      return this.readMnemonic();
    }
    const state = await walletStore.requireUnlockedState();
    const mnemonic = state.localSeeds?.[this.account.id];
    if (!mnemonic) {
      throw new Error(
        `No local recovery phrase found for account ${this.account.id}.`,
      );
    }
    return mnemonic;
  }

  async signArchPayload(opts: SignArchOptions): Promise<SignArchResult> {
    if (!opts.payloadHex) {
      throw new Error("LocalSeedSigner requires payloadHex");
    }
    const signature64Hex = signLocalArchPayload(
      await this.resolveMnemonic(),
      this.account.btcAddress,
      opts.payloadHex,
    );
    return { signature64Hex };
  }

  async signArchMessageHash(
    opts: SignArchMessageHashOptions,
  ): Promise<SignArchResult> {
    const signature64Hex = signLocalArchMessageHash(
      await this.resolveMnemonic(),
      this.account.btcAddress,
      opts.messageHashHex,
    );
    return { signature64Hex };
  }

  async signPsbt(opts: SignPsbtOptions): Promise<SignPsbtResult> {
    const signedPsbtHex = await signLocalPsbt(
      await this.resolveMnemonic(),
      opts.psbtHex,
      opts.inputsToSign,
    );
    return { signedPsbtHex };
  }
}
