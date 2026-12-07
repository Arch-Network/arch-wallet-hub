/**
 * LocalSeedSigner -- signs Arch payloads, BIP-322 Arch message hashes,
 * and P2TR PSBTs locally using the BIP-39 mnemonic stored inside the
 * encrypted keystore (`AppState.localSeeds[account.id]`).
 *
 * No Turnkey session or Hub round-trip is required.
 */
import type { NetworkId, WalletAccount } from "../state/types";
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
    private readonly readContext?: () => Promise<{
      mnemonic: string;
      network: NetworkId;
    }>,
  ) {}

  private async resolveContext(): Promise<{
    mnemonic: string;
    network: NetworkId;
  }> {
    if (this.readContext) {
      return this.readContext();
    }
    const state = await walletStore.requireUnlockedState();
    const mnemonic = state.localSeeds?.[this.account.id];
    if (!mnemonic) {
      throw new Error(
        `No local recovery phrase found for account ${this.account.id}.`,
      );
    }
    return { mnemonic, network: state.network };
  }

  async signArchPayload(opts: SignArchOptions): Promise<SignArchResult> {
    if (!opts.payloadHex) {
      throw new Error("LocalSeedSigner requires payloadHex");
    }
    const { mnemonic, network } = await this.resolveContext();
    const signature64Hex = signLocalArchPayload(
      mnemonic,
      network,
      opts.payloadHex,
    );
    return { signature64Hex };
  }

  async signArchMessageHash(
    opts: SignArchMessageHashOptions,
  ): Promise<SignArchResult> {
    const { mnemonic, network } = await this.resolveContext();
    const signature64Hex = signLocalArchMessageHash(
      mnemonic,
      network,
      opts.messageHashHex,
    );
    return { signature64Hex };
  }

  async signPsbt(opts: SignPsbtOptions): Promise<SignPsbtResult> {
    const { mnemonic, network } = await this.resolveContext();
    const signedPsbtHex = await signLocalPsbt(
      mnemonic,
      network,
      opts.psbtHex,
      opts.inputsToSign,
    );
    return { signedPsbtHex };
  }
}
