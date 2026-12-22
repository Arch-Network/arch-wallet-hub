/**
 * Prime funding in the service worker: what /prime/fund asks for, done for
 * the active account. Money only moves in `confirm`, for a preview the user
 * has seen, once, and not after the wallet has locked.
 */
import * as bitcoin from "bitcoinjs-lib";
import { identityAddress } from "../state/account-addresses";
import { isWatchAccount, type AppState } from "../state/types";
import { broadcastOrReconcile } from "../utils/btc-broadcast";
import { checkBtcAddress } from "../utils/btc-address";
import { buildFeeTiers, DEFAULT_FEE_TIER_ID, tierById } from "../utils/btc-fee-tiers";
import { buildUnsignedPsbt, ensureEccLib } from "../utils/btc-psbt";
import { hexToBytes } from "../utils/hex";
import type { IndexerClient } from "../utils/indexer";
import { type ArchMessage, archMessageHashHex } from "./arch-message";
import { AusdSession, readAusdStatus } from "./ausd-bridge";
import { admitWithdrawal, buildWithdrawal, readBtcBridgeStatus, registerDeposit, trackWithdrawal } from "./btc-bridge";
import { toXOnlyHex } from "./client";
import { type FundingAccount, type RequestExternal, signPsbt, signText } from "./funding-signer";
import {
  type BtcDepositPreview,
  type BtcWithdrawalPreview,
  type FundingApi,
  FundingError,
  type FundingPreview,
  type FundingReceipt,
  type FundingResponse,
} from "./funding-types";
import { createUnresolvedTransfers } from "./unresolved-transfers";
import type { WithdrawalRequest } from "./withdrawal-message";

const PREVIEW_TTL_MS = 2 * 60_000;

export interface FundingDeps {
  isUnlocked(): Promise<boolean>;
  getState(): Promise<AppState>;
  getIndexer(): Promise<IndexerClient>;
  requestExternal: RequestExternal;
  /** Something was sent, so what the wallet knows about Prime is out of date. */
  onSent(): void;
}

interface ActiveAccount extends FundingAccount {
  user: Uint8Array;
  publicKeyHex: string;
}

type Prepared = { accountId: string } & (
  | { preview: BtcDepositPreview; psbt: bitcoin.Psbt }
  | { preview: BtcWithdrawalPreview; request: WithdrawalRequest; message: ArchMessage }
);

export function createFunding(deps: FundingDeps) {
  const ausd = new AusdSession();
  /** The latest preview. Asking for another one replaces it. */
  let prepared: Prepared | null = null;
  const unresolved = createUnresolvedTransfers();
  let signing = false;
  let locks = 0;

  /** Every lock path calls this. Work already under way stops before it sends anything. */
  function wipe(): void {
    locks++;
    prepared = null;
    unresolved.clear();
    ausd.wipe();
  }

  async function active(): Promise<ActiveAccount> {
    if (!(await deps.isUnlocked())) throw new FundingError("locked");
    const state = await deps.getState();
    if (state.network !== "mainnet") throw new FundingError("mainnet_only");
    const account = state.accounts.find((a) => a.id === state.activeAccountId);
    if (!account || isWatchAccount(account)) throw new FundingError("watch_only");
    const address = identityAddress(account, "mainnet");
    const publicKeyHex = toXOnlyHex(account.publicKeyHex);
    ensureEccLib();
    // The bridge pays this Arch key, so be sure it's the one the address signs for.
    if (!address || !publicKeyHex || bitcoin.payments.p2tr({ internalPubkey: hexToBytes(publicKeyHex) }).address !== address) {
      throw new FundingError("no_mainnet_address");
    }
    return { account, address, publicKeyHex, user: hexToBytes(publicKeyHex) };
  }

  /** One signature at a time, whichever window asks. */
  async function signingAlone<T>(work: (assertUnlocked: () => void) => Promise<T>): Promise<T> {
    if (signing) throw new FundingError("in_progress");
    signing = true;
    const startedAt = locks;
    try {
      return await work(() => {
        if (locks !== startedAt) throw new FundingError("locked");
      });
    } finally {
      signing = false;
    }
  }

  async function checkOpen(user: Uint8Array, direction: "deposit" | "withdrawal") {
    const status = await readBtcBridgeStatus(user);
    const block = direction === "deposit" ? status.depositBlock : status.withdrawalBlock;
    if (block) throw new FundingError(block);
    return status;
  }

  function checkAmount(amountSats: number, min: number, max: number): void {
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) throw new FundingError("invalid_amount");
    if (amountSats < min || amountSats > max) {
      throw new FundingError("amount_outside_limits", { minimum_sats: String(min), maximum_sats: String(max) });
    }
  }

  const newPreview = (amountSats: number) => ({
    id: crypto.randomUUID(),
    expiresAt: Date.now() + PREVIEW_TTL_MS,
    amountSats,
  });

  async function previewBtcDeposit(amountSats: number): Promise<BtcDepositPreview> {
    prepared = null;
    const startedAt = locks;
    const { account, address, user } = await active();
    unresolved.refuseWhilePending(account.id, "btc-deposit");
    const status = await checkOpen(user, "deposit");
    checkAmount(amountSats, status.minDepositSats, status.maxDepositSats);
    const depositAddress = await registerDeposit(user);

    const indexer = await deps.getIndexer();
    const tiers = buildFeeTiers(await indexer.getBtcFeeEstimates().catch(() => null));
    const feeRate = tierById(tiers, DEFAULT_FEE_TIER_ID).satPerVbyte;
    const { psbt } = await buildUnsignedPsbt({ indexer, fromAddress: address, toAddress: depositAddress, amountSats, feeRate }).catch(
      (err) => {
        throw new FundingError(BTC_BUILD_ERRORS[err?.code] ?? "unavailable");
      },
    );
    const preview: BtcDepositPreview = {
      ...newPreview(amountSats),
      kind: "btc-deposit",
      fromAddress: address,
      depositAddress,
      networkFeeSats: psbtFee(psbt),
      feeRate,
      bridgeFeeSats: status.depositFeeSats,
      receiveSats: amountSats - status.depositFeeSats,
    };
    if (startedAt !== locks) throw new FundingError("locked");
    prepared = { accountId: account.id, preview, psbt };
    return preview;
  }

  async function previewBtcWithdrawal(amountSats: number, destination: string): Promise<BtcWithdrawalPreview> {
    prepared = null;
    const startedAt = locks;
    const { account, user } = await active();
    unresolved.refuseWhilePending(account.id, "btc-withdrawal");
    const checked = checkBtcAddress(String(destination), "mainnet");
    if (!checked.ok) throw new FundingError("invalid_destination");
    const status = await checkOpen(user, "withdrawal");
    checkAmount(amountSats, status.minWithdrawalSats, status.maxWithdrawalSats);
    if (status.abtcSats !== null && status.abtcSats < amountSats) {
      throw new FundingError("insufficient_balance", { available_units: String(status.abtcSats) });
    }
    const script = bitcoin.address.toOutputScript(checked.address, bitcoin.networks.bitcoin);
    const { request, message } = await buildWithdrawal({ user, amountSats, script });
    const preview: BtcWithdrawalPreview = {
      ...newPreview(amountSats),
      kind: "btc-withdrawal",
      fromArchAddress: account.archAddress ?? "",
      destination: checked.address,
      payoutFeeSats: status.payoutFeeSats,
      maxMinerFeeSats: status.maxMinerFeeSats,
    };
    if (startedAt !== locks) throw new FundingError("locked");
    prepared = { accountId: account.id, preview, request, message };
    return preview;
  }

  function confirm(previewId: string): Promise<FundingReceipt> {
    return signingAlone(async (assertUnlocked) => {
      const signer = await active();
      const job = prepared;
      if (!job || job.preview.id !== previewId || job.accountId !== signer.account.id || job.preview.expiresAt <= Date.now()) {
        throw new FundingError("preview_expired");
      }
      // Previewed before an earlier send of this kind turned out unclear.
      unresolved.refuseWhilePending(signer.account.id, job.preview.kind);
      prepared = null;
      try {
        return await signAndSend(job, signer, assertUnlocked);
      } catch (err) {
        if (!(err instanceof FundingError)) throw new FundingError("signing_failed");
        // The page opens a signing session and confirms again. Nothing was sent.
        if (err.code === "session_needed") {
          assertUnlocked();
          prepared ??= job;
        }
        if (err.code === "outcome_unknown") {
          unresolved.add(signer.account.id, { preview: job.preview, details: err.details ?? {} });
        }
        throw err;
      }
    });
  }

  async function signAndSend(job: Prepared, signer: ActiveAccount, assertUnlocked: () => void): Promise<FundingReceipt> {
    if ("psbt" in job) {
      // The bridge may have paused since the preview.
      await checkOpen(signer.user, "deposit");
      assertUnlocked();
      const tx = await signPsbt(signer, job.psbt, deps.requestExternal);
      const indexer = await deps.getIndexer();
      assertUnlocked();
      const txid = tx.getId();
      await broadcastOrReconcile(indexer, tx.toHex()).catch((err) => {
        throw new FundingError(refusedByNetwork(err) ? "rejected" : "outcome_unknown", { txid });
      });
      deps.onSent();
      return { kind: "btc-deposit", txid };
    }
    assertUnlocked();
    const signature = await signText(signer, archMessageHashHex(job.message), deps.requestExternal);
    assertUnlocked();
    await admitWithdrawal(job.request, job.message, signature);
    deps.onSent();
    return { kind: "btc-withdrawal", nonce: String(job.request.nonce) };
  }

  const ausdUser = ({ account, publicKeyHex }: ActiveAccount) => ({ accountId: account.id, publicKeyHex });

  const activeAccountId = async () => (await active()).account.id;

  const api: FundingApi = {
    btcStatus: async () => readBtcBridgeStatus((await active()).user),
    previewBtcDeposit,
    previewBtcWithdrawal,
    confirm,
    unresolved: async (kind: FundingPreview["kind"]) => unresolved.get(await activeAccountId(), kind),
    acknowledge: async (kind: FundingPreview["kind"]) => unresolved.delete(await activeAccountId(), kind),
    trackBtcWithdrawal: async (nonce) => trackWithdrawal((await active()).user, String(nonce)),
    async ausdStatus() {
      await active();
      return readAusdStatus();
    },
    ausdDepositAddress: (routeId, destination) =>
      signingAlone(async (assertUnlocked) => {
        const signer = await active();
        const { routes, depositsPaused } = await readAusdStatus();
        const route = routes.find((r) => r.routeId === routeId);
        if (depositsPaused) throw new FundingError("deposits_paused");
        if (!route?.destinations.includes(destination)) throw new FundingError("rejected");
        assertUnlocked();
        await ausd.signIn(ausdUser(signer), (text) => signText(signer, text, deps.requestExternal));
        return ausd.depositAddress(ausdUser(signer), route, destination);
      }),
    ausdDeposits: async (routeId) => ausd.deposits(ausdUser(await active()), Number(routeId)),
  };

  /** Answer a wallet page. The caller has checked that it is one. */
  async function answer(message: { method?: unknown; args?: unknown }): Promise<FundingResponse> {
    try {
      const { method, args } = message;
      if (typeof method !== "string" || !Object.hasOwn(api, method) || !Array.isArray(args)) throw new FundingError("rejected");
      const run = api[method as keyof FundingApi] as (...args: unknown[]) => Promise<unknown>;
      return { ok: true, value: await run(...args) };
    } catch (err) {
      const { code, details } = err instanceof FundingError ? err : new FundingError("unavailable");
      return { ok: false, error: { code, details } };
    }
  }

  /** Call when the stored wallet changes: a session and a warning are only good for their account. */
  async function onWalletChange(): Promise<void> {
    const state = await deps.getState();
    unresolved.keepOnlyFor(state.activeAccountId);
    ausd.keepOnlyFor(state.network === "mainnet" ? state.activeAccountId : null);
  }

  return { answer, wipe, onWalletChange };
}

const BTC_BUILD_ERRORS: Record<string, "insufficient_btc" | "protected_btc"> = {
  NO_UTXOS: "insufficient_btc",
  INSUFFICIENT_BALANCE: "insufficient_btc",
  INSUFFICIENT_SPENDABLE_BTC: "protected_btc",
};

/** Bitcoin nodes answer 400 to a transaction they won't relay. Any other failure doesn't say whether it went out. */
function refusedByNetwork(err: unknown): boolean {
  const { upstreamStatus, message } = err as { upstreamStatus?: number; message?: string };
  return upstreamStatus === 400 && !/already/i.test(message ?? "");
}

/** Inputs minus outputs: what the miner gets, including change too small to return. */
function psbtFee(psbt: bitcoin.Psbt): number {
  const inputs = psbt.data.inputs.reduce((sum, input) => sum + input.witnessUtxo!.value, 0n);
  return Number(psbt.txOutputs.reduce((left, output) => left - output.value, inputs));
}
