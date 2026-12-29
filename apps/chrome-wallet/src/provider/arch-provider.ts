import { ProviderEventEmitter } from "./events";
import { RpcChannel } from "./rpc-channel";
import { relayWalletEvents, type ConnectResult } from "./wallet-events";

const channel = new RpcChannel({ prefix: "arch" });
const emitter = new ProviderEventEmitter();
const connection = relayWalletEvents(emitter, (account) => emitter.emit("accountChanged", account));

export const archProvider = {
  isArchWallet: true as const,

  /**
   * `signArchMessageHash` takes the transaction as its second argument and
   * shows what it does. Check this, not that the method exists: wallets
   * before v0.4.0 sign a hash the chain refuses, and those before v0.7.18
   * refuse linked Xverse and UniSat accounts.
   */
  previewsArchTransactions: true as const,

  async connect() {
    const result = await channel.request<ConnectResult>("CONNECT");
    connection.opened();
    emitter.emit("connect", result);
    return result;
  },

  async disconnect() {
    await channel.request("DISCONNECT");
    connection.closed();
  },

  async getAccount() {
    return channel.request<{
      address: string;
      publicKey: string;
      archAddress: string;
      kind?: string;
    } | null>("GET_ACCOUNT");
  },

  async getBalance() {
    return channel.request<{ lamports: string; arch: string }>("GET_BALANCE");
  },

  /**
   * `status: "submitted"`: the transfer was sent but not confirmed when
   * the wallet answered. It may still fail on chain; follow `txid`, and
   * don't resend while it is pending. Absent once it has confirmed.
   */
  async sendTransfer(params: { to: string; lamports: string }) {
    return channel.request<{ txid: string; status?: "submitted" }>("SEND_TRANSFER", params);
  },

  /** See `sendTransfer` for `status`. */
  async sendTokenTransfer(params: { mint: string; to: string; amount: string }) {
    return channel.request<{ txid: string; status?: "submitted" }>("SEND_TOKEN_TRANSFER", params);
  },

  async signMessage(message: Uint8Array) {
    const hex = Array.from(message)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return channel.request<{ signature: string }>("SIGN_MESSAGE", { message: hex });
  },

  /**
   * Sign an Arch SanitizedMessage hash (the 32-byte digest produced
   * by `SanitizedMessageUtil.hash(message)` in `@arch-network/arch-sdk`)
   * and return the 64-byte (r||s) Schnorr signature as hex.
   *
   * The signer wraps the hash in the BIP-322 to-sign taproot sighash
   * for the connected account's BTC address and signs that digest
   * locally via the in-extension Turnkey session -- no Wallet Hub
   * round-trip. The returned signature is what arch-sdk's
   * `SignatureUtil.adjustSignature` accepts directly (length === 64
   * branch), so dapps can build their own `RuntimeTransaction` and
   * submit via any Arch RPC.
   *
   * Designed for dapps with custom Arch programs whose instructions
   * are not covered by Wallet Hub's canonical `arch.*` action types.
   * Always gated by the same approval popup as the other signing
   * methods.
   *
   * Pass the transaction too, as `SanitizedMessageUtil.serialize(message)`.
   * The wallet checks it against the hash and shows the user what it does;
   * without it the user is warned that they are signing blind. Wallets that
   * read it have `previewsArchTransactions`; earlier ones ignore it.
   */
  async signArchMessageHash(messageHash: Uint8Array, message?: Uint8Array) {
    if (messageHash.length !== 32) {
      throw new Error(
        `signArchMessageHash expects a 32-byte hash; got ${messageHash.length} bytes`,
      );
    }
    const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return channel.request<{ signature64Hex: string }>(
      "SIGN_ARCH_MESSAGE_HASH",
      { messageHashHex: toHex(messageHash), ...(message && { messageHex: toHex(message) }) },
    );
  },

  /**
   * Events: `connect`, `disconnect`, `lock`, `unlock`, `networkChanged`
   * (network id) and `accountChanged` (the connected account, or null
   * while it isn't the wallet's active one on this network).
   */
  on(event: string, cb: (...args: unknown[]) => void) {
    emitter.on(event, cb);
  },

  removeListener(event: string, cb: (...args: unknown[]) => void) {
    emitter.off(event, cb);
  },
};
