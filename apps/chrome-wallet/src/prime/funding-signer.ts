/**
 * Signing for Prime funding, for every kind of account that can sign. Runs
 * in the service worker, and what it returns goes to the network only.
 */
import * as ecc from "@bitcoinerlab/secp256k1";
import * as bitcoin from "bitcoinjs-lib";
import { walletVault } from "../state/wallet-vault";
import { isExternalAccount, isLocalAccount, type WalletAccount } from "../state/types";
import { finalizeSignedPsbt } from "../utils/btc-psbt";
import { bytesToHex, hexToBytes } from "../utils/hex";
import { signPsbtViaRawSighash } from "../utils/psbt-raw-sign";
import type { BridgeResponse } from "../wallets/bridge/protocol";
import { bip322TaprootDigest, schnorrFromWallet } from "./arch-message";
import { FundingError } from "./funding-types";
import { signWithTurnkey } from "./turnkey-stamp";

/** An account that can sign on mainnet, and the Taproot address it signs for. */
export interface FundingAccount {
  account: WalletAccount;
  address: string;
}

/** Ask a linked wallet, through its connector window. */
export type RequestExternal = (message: { request: unknown }) => Promise<BridgeResponse>;

const SIGHASH_ALL = 1;

async function askLinkedWallet(
  request: RequestExternal,
  { account, address }: FundingAccount,
  method: "signMessage" | "signBtcPsbt",
  args: object,
): Promise<Record<string, unknown>> {
  const response = await request({
    request: { provider: account.externalProvider, method, args: { address, network: "mainnet", ...args } },
  });
  if (!response.success) throw new FundingError("signing_failed");
  return (response.data ?? {}) as Record<string, unknown>;
}

/** The 64-byte BIP-322 signature over `text`, checked before it is used for anything. */
export async function signText(signer: FundingAccount, text: string, external: RequestExternal): Promise<Uint8Array> {
  const { account, address } = signer;
  const digest = bip322TaprootDigest(address, text);
  let signature: Uint8Array;
  if (isExternalAccount(account)) {
    const signed = await askLinkedWallet(external, signer, "signMessage", { message: text });
    signature = schnorrFromWallet(String(signed.signature));
  } else {
    const digestHex = bytesToHex(digest);
    signature = hexToBytes(
      isLocalAccount(account)
        ? await walletVault.signLocalArchPayload(account.id, address, digestHex)
        : await signWithTurnkey(account, digestHex),
    );
  }
  const outputKey = bitcoin.address.fromBech32(address).data;
  // Linked wallets may sign for SIGHASH_ALL, which Arch also accepts.
  const valid =
    signature.length === 64 &&
    [digest, bip322TaprootDigest(address, text, SIGHASH_ALL)].some((d) => ecc.verifySchnorr(d, outputKey, signature));
  if (!valid) throw new FundingError("signing_failed");
  return signature;
}

/** Sign every input of `psbt` and return the raw transaction, which is known to be the same one. */
export async function signPsbt(signer: FundingAccount, psbt: bitcoin.Psbt, external: RequestExternal): Promise<bitcoin.Transaction> {
  const { account } = signer;
  let signedBase64: string;
  if (isExternalAccount(account)) {
    const inputIndexes = Array.from({ length: psbt.inputCount }, (_, i) => i);
    const signed = await askLinkedWallet(external, signer, "signBtcPsbt", { psbtBase64: psbt.toBase64(), inputIndexes });
    signedBase64 =
      typeof signed.signedPsbtHex === "string"
        ? btoa(String.fromCharCode(...hexToBytes(signed.signedPsbtHex)))
        : String(signed.signedPsbtBase64);
  } else if (isLocalAccount(account)) {
    signedBase64 = bitcoin.Psbt.fromHex(await walletVault.signLocalPsbt(account.id, psbt.toHex())).toBase64();
  } else {
    // A copy, so a failed attempt leaves nothing half signed behind.
    const copy = bitcoin.Psbt.fromHex(psbt.toHex());
    signedBase64 = (await signPsbtViaRawSighash(copy, (digestHex) => signWithTurnkey(account, digestHex))).toBase64();
  }
  const signed = bitcoin.Transaction.fromHex(finalizeSignedPsbt(signedBase64, bitcoin.networks.bitcoin));
  if (signed.getId() !== unsignedTxid(psbt)) throw new FundingError("signing_failed");
  return signed;
}

/** A segwit txid covers every input and output but no signature. */
function unsignedTxid(psbt: bitcoin.Psbt): string {
  const tx = new bitcoin.Transaction();
  tx.version = psbt.version;
  tx.locktime = psbt.locktime;
  for (const input of psbt.txInputs) tx.addInput(input.hash, input.index, input.sequence);
  for (const output of psbt.txOutputs) tx.addOutput(output.script, output.value);
  return tx.getId();
}
