import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import * as bitcoin from "bitcoinjs-lib";
import { signerForAccount } from "../../signers/Signer";
import { useWallet } from "../../hooks/useWallet";
import type { NetworkStatus } from "../../hooks/useApiStatus";
import {
  getClient,
  getExternalUserId,
  deriveArchAccountAddress,
  formatWalletHubError,
  isWalletHubAuthError,
  isWalletHubUnknownResourceError,
  resetHubConfigToDefaults,
} from "../../utils/sdk";
import { getIndexer } from "../../utils/indexer";
import { fetchWalletOverview } from "../../utils/wallet-overview";
import { isWrongNetworkAddress, detectBtcNetwork } from "../../utils/addressNetwork";
import {
  btcAddressReady,
  checkBtcAddress,
  INVALID_BTC_ADDRESS_MESSAGE,
  normalizeBtcAddress,
} from "../../utils/btc-address";
import { identityAddress } from "../../state/account-addresses";
import QrScanner from "../../components/QrScanner";
import BackBar from "../../components/BackBar";
import { buildUnsignedPsbt, finalizeSignedPsbt } from "../../utils/btc-psbt";
import { buildSendAllPsbt } from "../../utils/btc-send-all";
import {
  canSignPreparedBtc,
  createLatestOnly,
  feeTierAfterFailedPrepare,
} from "../../utils/btc-prepare-sequence";
import { dustThresholdForAddress } from "../../utils/btc-dust";
import {
  sameSendFlowTarget,
  sendFlowSwitch,
  sendFlowSwitchNotice,
  sendFlowTarget,
  type SendFlowTarget,
} from "../../utils/send-flow-target";
import {
  buildExplorerUrl,
  notifyTxBroadcast,
  notifyTxFailed,
} from "../../utils/notifications";
import {
  buildFeeTiers,
  DEFAULT_FEE_TIER_ID,
  tierById,
  type FeeTier,
  type FeeTierId,
} from "../../utils/btc-fee-tiers";
import BtcFeeTierPicker from "../../components/BtcFeeTierPicker";
import { formatBtc, formatArch, formatTokenAmount, formatArchId, formatBtcUsd, formatUsd, truncateAddress } from "../../utils/format";
import { useBtcUsdPrice } from "../../hooks/useBtcUsdPrice";
import { enrichIndexerTokens } from "../../utils/enrich-token";
import { walletStore } from "../../state/wallet-store";
import {
  clearSendForm,
  loadSendForm,
  saveSendForm,
} from "../../state/send-form-session";
import { isExternalAccount, isWatchAccount, type NetworkId, type WalletAccount } from "../../state/types";
import { getExternalWalletAdapter } from "../../wallets/external-wallets";
import { extractSchnorrHexFromWalletSignature } from "../../utils/bip322-witness";
import { isUserRejection } from "../../wallets/bridge/errors";
import { signerInfo } from "../../wallets/capabilities";
import { reopenForExternalSigning } from "../../utils/runtime-context";
import { broadcastOrReconcile } from "../../utils/btc-broadcast";
import ArchIcon from "../../components/ArchIcon";
import { SignerBadge } from "../../components/AccountSwitcher";
import { TokenIcon } from "../../components/TokenIcon";
import { buildSessionSigner } from "../../utils/hub-session";
import { reconcileHubResourceId } from "../../utils/hub-resource";
import { hubIntentFee, verifyHubSigningRequest } from "../../utils/hub-signing-request-verify";
import { feeChargedTo } from "../../utils/arch-fee";
import { parseU64DecimalString } from "../../utils/u64-amount";
import { buildSendHubAction } from "../../utils/send-hub-action";
import { mintHubSessionWithRecovery } from "../../session/hub-session-recovery";
import {
  EmailSessionNeededError,
  ensureSigningSessionForAccount,
} from "../../session/ensure-signing-session";
import SessionBootstrapper from "../../session/SessionBootstrapper";
import {
  btcInputToUsd,
  parseArchAmountToLamports,
  parseBtcAmountToSats,
  parseTokenDisplayAmountToRaw,
  rawTokenAmountToInput,
  tryParseArchAmountToLamports,
  tryParseBtcAmountToSats,
  tryParseTokenDisplayAmountToRaw,
  usdInputToBtc,
} from "../../utils/send-amounts";
import { displayAmountUsd, tokenUsdValue, usdPerUnitForMint } from "../../utils/token-usd";
import { isArchName, isAnsEnabledForNetwork, resolveName, type NameResolution } from "../../utils/name-service";
import ErrorBanner from "../../components/ErrorBanner";
import {
  pollSigningRequestOutcome,
  submitSigningRequestSafely,
  type HubSubmitOutcome,
} from "../../utils/hub-submit-outcome";

type AssetType = "btc" | "arch" | "apl";
type RecipientResolution =
  | { status: "idle" | "resolving" | "invalid"; result: null }
  | { status: "resolved"; result: NameResolution };

interface TokenHolding {
  mint: string;
  tokenAccount?: string;
  balance: number;
  rawAmount: string;
  decimals: number;
  symbol?: string;
  name?: string;
  uiAmount: string;
  image?: string;
}

/**
 * Single source of truth for the asset chip rendered in every Send step.
 *
 * Keeps the native-asset glyphs (BTC `₿`, ARCH letter mark) intact while
 * routing APL tokens through `TokenIcon` so registry-supplied images
 * (USDC, USDT, aBTC, etc.) match what Dashboard / Tokens / Token Detail
 * already render. Previously the Send flow hardcoded the generic Arch
 * glyph for every APL token, which made USDC/aBTC look "generic" only
 * here — a visible inconsistency the user flagged.
 *
 * The `inline` variant returns a compact 20px chip with no surrounding
 * circle for the review row, where the larger `.asset-icon` (36px)
 * would dominate the value column.
 */
function renderAssetIcon(
  asset: AssetType | null,
  token: TokenHolding | null,
  options?: { inline?: boolean }
): React.ReactNode {
  if (options?.inline) {
    if (asset === "btc") {
      return <span className="send-inline-icon btc" aria-hidden>₿</span>;
    }
    if (asset === "arch") {
      return (
        <span className="send-inline-icon arch" aria-hidden>
          <ArchIcon size={14} />
        </span>
      );
    }
    return (
      <TokenIcon
        image={token?.image}
        symbol={token?.symbol || "APL"}
        size={20}
      />
    );
  }
  if (asset === "btc") {
    return <div className="asset-icon btc">₿</div>;
  }
  if (asset === "arch") {
    return <div className="asset-icon arch"><ArchIcon size={18} /></div>;
  }
  return (
    <TokenIcon
      image={token?.image}
      symbol={token?.symbol || "APL"}
      size={28}
      wrapperClassName="asset-icon apl"
    />
  );
}

interface BtcPrepareResult {
  psbtHex: string;
  psbtBase64: string;
  /** Exactly what the recipient output pays; the review renders this. */
  amountSats: number;
  toAddress: string;
  feeSats: number;
  feeRate: number;
  changeSats: number;
  inputCount: number;
  /** Fee tier this PSBT was built at. */
  feeTierId: FeeTierId;
  /** Built by the MAX ("send everything") path: no change, amount = total - fee. */
  sendAll: boolean;
  /** Address whose UTXOs the PSBT spends. */
  fromAddress: string;
  /** Account + network the PSBT was built for. */
  target: SendFlowTarget;
}

/** What the review screen was built for; Confirm signs only for this. */
interface ReviewTarget {
  target: SendFlowTarget;
  account: WalletAccount;
}

const ARCH_EXPLORER_TESTNET = "https://explorer.arch.network/testnet/tx/";
const ARCH_EXPLORER_MAINNET = "https://explorer.arch.network/tx/";
const BTC_EXPLORER_TESTNET = "https://mempool.space/testnet4/tx/";
const BTC_EXPLORER_MAINNET = "https://mempool.space/tx/";

const ASSET_META: Record<AssetType, { label: string; unit: string }> = {
  btc: { label: "Bitcoin", unit: "BTC" },
  arch: { label: "ARCH", unit: "ARCH" },
  apl: { label: "APL Token", unit: "tokens" },
};

interface SendProps {
  networkStatus?: NetworkStatus;
}

function btcUsdSubtitle(sats: number, btcUsd: number | null): string | null {
  if (sats <= 0) return null;
  return formatBtcUsd(sats, btcUsd);
}

/** Fiat value of a held APL balance, when the mint has a price. */
function tokenBalanceUsdLabel(
  token: TokenHolding,
  network: NetworkId,
  btcUsd: number | null,
): string | null {
  const usd = tokenUsdValue(
    token.rawAmount,
    token.decimals,
    usdPerUnitForMint(token.mint, network, btcUsd),
  );
  return usd != null ? formatUsd(usd) : null;
}

/**
 * Fiat value of the amount the user is typing. aBTC tracks BTC/USD;
 * dollar-pegged mints sit at $1. Unpriced mints return null.
 */
function tokenSendUsdLabel(
  token: TokenHolding,
  displayAmount: string,
  network: NetworkId,
  btcUsd: number | null,
): string | null {
  const usd = displayAmountUsd(
    displayAmount,
    usdPerUnitForMint(token.mint, network, btcUsd),
  );
  return usd != null ? formatUsd(usd) : null;
}

export default function Send({ networkStatus }: SendProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeAccount, state, addRecentRecipient, removeRecentRecipient } = useWallet();
  const { price: btcUsd } = useBtcUsdPrice();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [asset, setAsset] = useState<AssetType | null>(null);
  const [selectedToken, setSelectedToken] = useState<TokenHolding | null>(null);
  const [recipient, setRecipient] = useState("");
  const [recipientResolution, setRecipientResolution] = useState<RecipientResolution>({
    status: "idle",
    result: null,
  });
  const [reviewRecipient, setReviewRecipient] = useState<string | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [amount, setAmount] = useState("");
  const presetMint = searchParams.get("mint");
  const presetAsset = searchParams.get("asset");
  const [loading, setLoading] = useState(false);
  // Phase hint shown on the primary button while a signing flow is
  // in-flight. External-wallet flows hop through several async stages
  // (wallet popup → Hub submit → broadcast); without per-phase copy
  // the spinner reads as "frozen" and users assume it's hung.
  const [signStatus, setSignStatus] = useState<string | null>(null);
  const [error, setError] = useState("");
  // The network the send went out on: the result's explorer link must
  // not follow a network switch made while the send was in flight.
  const [txResult, setTxResult] = useState<{ txid: string; rawTxid: string; network: NetworkId } | null>(null);
  // Arch/APL sends: the Hub's outcome pinned to the network it was sent on.
  // `pending` = sent, not confirmed yet (shown as "Submitted — confirming"
  // and polled, never as a failure).
  const [archOutcome, setArchOutcome] = useState<(HubSubmitOutcome & { network: NetworkId }) | null>(null);
  const [archPollDone, setArchPollDone] = useState(false);
  const [otpAccount, setOtpAccount] = useState<WalletAccount | null>(null);
  const [btcAmountMode, setBtcAmountMode] = useState<"btc" | "usd">("btc");
  const [btcUsdAmount, setBtcUsdAmount] = useState("");

  const [btcConfirmed, setBtcConfirmed] = useState<number>(0);
  const [btcPending, setBtcPending] = useState<number>(0);
  // Sats locked in inscription / rune outputs. Drives the MAX button
  // (caps at spendable, not total) and the asset-row subtitle. Stays
  // 0 on mainnet during sync since the indexer omits the field.
  const [btcProtected, setBtcProtected] = useState<number>(0);
  const [btcLoaded, setBtcLoaded] = useState(false);
  const [archBalance, setArchBalance] = useState<string | null>(null);
  const [tokensHeld, setTokensHeld] = useState<TokenHolding[]>([]);

  const [btcPrepare, setBtcPrepare] = useState<BtcPrepareResult | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [feeTiers, setFeeTiers] = useState<FeeTier[]>(() => buildFeeTiers(null));
  const [feeTierId, setFeeTierId] = useState<FeeTierId>(DEFAULT_FEE_TIER_ID);
  // MAX on a BTC send: spend every spendable UTXO and derive the
  // amount from the fee, instead of sending the typed amount.
  const [btcSendAll, setBtcSendAll] = useState(false);
  const [prepareGate] = useState(createLatestOnly);
  const btcPrepareRef = useRef<BtcPrepareResult | null>(null);
  btcPrepareRef.current = btcPrepare;
  const [review, setReview] = useState<ReviewTarget | null>(null);
  // Shown on the form after an account / network switch dropped a review.
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);

  // ── Account / network switch ──────────────────────────────────
  //
  // The header switcher is reachable on this page. A review belongs to
  // the account + network it was built for: a BTC PSBT spends that
  // account's UTXOs, and an ARCH / APL amount was checked against that
  // account's balance. When either changes, drop the review and any
  // in-flight prepare and send the user back to the form. A send that
  // is already signing / broadcasting is left to finish for the account
  // it was sent from.
  const flowTarget = sendFlowTarget(activeAccount?.id, state.network);
  const flowTargetRef = useRef<SendFlowTarget | null>(flowTarget);
  const sendInFlightRef = useRef<SendFlowTarget | null>(null);
  const stepRef = useRef(step);
  stepRef.current = step;
  const assetRef = useRef(asset);
  assetRef.current = asset;
  // Declared here (used by the parked-form restore below) so the switch
  // reset can drop a pending APL mint along with the token.
  const pendingTokenMintRef = useRef<string | null>(null);

  const resetForSwitch = useCallback(
    (notice: string) => {
      prepareGate.cancel();
      setPreparing(false);
      setBtcPrepare(null);
      setReview(null);
      setReviewRecipient(null);
      setOtpAccount(null);
      setSignStatus(null);
      setError("");
      const current = stepRef.current;
      // A finished send keeps its result; the asset picker has nothing to drop.
      if (current === 4 || current === 1) return;
      if (assetRef.current === "apl") {
        // Token holdings are per account: the selected token may not
        // exist (or have that balance) on the new one.
        pendingTokenMintRef.current = null;
        setSelectedToken(null);
        setAsset(null);
        setAmount("");
        setStep(1);
      } else {
        setStep(2);
      }
      setSwitchNotice(notice);
    },
    [prepareGate],
  );

  useEffect(() => {
    const prev = flowTargetRef.current;
    flowTargetRef.current = flowTarget;
    const change = sendFlowSwitch(prev, flowTarget);
    if (!change) return;
    // A send already signing / broadcasting finishes for the account it
    // was sent from; finishSend() resets afterwards if it failed.
    if (sendInFlightRef.current) return;
    resetForSwitch(sendFlowSwitchNotice(change));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount?.id, state.network, resetForSwitch]);

  /** Bookkeeping after a send settles; see the switch effect above. */
  const finishSend = useCallback(
    (startedFor: SendFlowTarget, sent: boolean) => {
      sendInFlightRef.current = null;
      if (sent) return;
      const change = sendFlowSwitch(startedFor, flowTargetRef.current);
      if (change) resetForSwitch(sendFlowSwitchNotice(change));
    },
    [resetForSwitch],
  );

  useEffect(() => {
    setReviewRecipient(null);
    if (asset === "btc" || !recipient.trim()) {
      setRecipientResolution({ status: "idle", result: null });
      return;
    }

    let cancelled = false;
    setRecipientResolution({ status: "resolving", result: null });
    const timeout = setTimeout(() => {
      void resolveName(recipient, { network: state.network }).then((result) => {
        if (cancelled) return;
        setRecipientResolution(
          result
            ? { status: "resolved", result }
            : { status: "invalid", result: null },
        );
      });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [asset, recipient, state.network]);

  // BTC sends spend from the Taproot identity address only, so that's
  // the balance shown here (an Xverse payment balance is not).
  const btcIdentity = activeAccount ? identityAddress(activeAccount, state.network) ?? "" : "";

  useEffect(() => {
    if (!activeAccount) return;
    // Balances on screen belong to the previous account / network (or
    // address): don't show them, or let MAX use them, until this load
    // lands. A slow load for the previous one must not land after it.
    let cancelled = false;
    setBtcLoaded(false);
    setBtcConfirmed(0);
    setBtcPending(0);
    setBtcProtected(0);
    setArchBalance(null);
    setTokensHeld((prev) => (prev.length ? [] : prev));
    const timeout = setTimeout(() => {
      if (!btcLoaded) setBtcLoaded(true);
      setArchBalance((prev) => prev ?? "0");
    }, 8000);

    const loadBalances = async () => {
      const indexer = await getIndexer();
      const archAddr =
        activeAccount.archAddress ||
        (activeAccount.publicKeyHex ? deriveArchAccountAddress(activeAccount.publicKeyHex) : "");
      const btcAddr = btcIdentity;

      try {
        const o = await fetchWalletOverview(indexer, {
          inputAddress: activeAccount.btcAddress,
          archAccountAddress: archAddr,
          btcAddress: btcAddr,
        });
        if (cancelled) return;
        const btcSummary = o.btc.summary as any;
        let confirmed = 0;
        let pending = 0;

        if (btcSummary?.chain_stats) {
          confirmed = (btcSummary.chain_stats.funded_txo_sum ?? 0) - (btcSummary.chain_stats.spent_txo_sum ?? 0);
          pending = (btcSummary.mempool_stats?.funded_txo_sum ?? 0) - (btcSummary.mempool_stats?.spent_txo_sum ?? 0);
        } else if (Array.isArray(btcSummary?.outputs)) {
          for (const utxo of btcSummary.outputs) {
            const val = Number(utxo.value ?? 0);
            if (utxo.spent?.spent) continue;
            if (utxo.status?.confirmed) {
              confirmed += val;
            } else {
              pending += val;
            }
          }
        } else if (typeof btcSummary?.value === "number") {
          confirmed = btcSummary.value;
        }

        setBtcConfirmed(confirmed);
        setBtcPending(pending);
        setBtcProtected(
          typeof btcSummary?.protected_value === "number"
            ? btcSummary.protected_value
            : 0
        );
        setBtcLoaded(true);

        const lamports = o.arch.account?.lamports_balance ?? 0;
        setArchBalance(String(lamports));
      } catch {
        if (cancelled) return;
        setBtcLoaded(true);
        setArchBalance("0");
      }

      try {
        const tokenAddr = archAddr || activeAccount.btcAddress;
        const tokens = await indexer.getAccountTokens(tokenAddr);
        const rawTokens = tokens?.tokens ?? [];
        // Route through the shared enrichment pipeline so the wallet's
        // known-mints registry (e.g. wrapped BTC → "aBTC") wins over
        // raw indexer fields. This keeps the asset picker, send form,
        // and confirmation step consistent with the Tokens/Dashboard
        // pages.
        const enriched = await enrichIndexerTokens(rawTokens, state.network, indexer);
        if (cancelled) return;
        const held: TokenHolding[] = enriched.map((e) => ({
          mint: e.mint,
          tokenAccount: e.tokenAccount || undefined,
          balance: e.balance,
          rawAmount: String(e.balance),
          decimals: e.decimals,
          symbol: e.symbol,
          name: e.name,
          uiAmount: e.uiAmount,
          image: e.image,
        }));
        setTokensHeld(held);
      } catch {
        if (!cancelled) setTokensHeld([]);
      }
    };
    loadBalances();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [
    activeAccount?.id,
    activeAccount?.btcAddress,
    activeAccount?.archAddress,
    activeAccount?.publicKeyHex,
    btcIdentity,
    state.network,
  ]);

  // ── Form-state persistence (chrome.storage.session) ───────────
  //
  // MV3 popups unmount on focus loss; without persistence the user
  // loses every keystroke when they click out to grab a recipient
  // address from another app. Restore once on mount when there's
  // no explicit deep-link / preset URL param taking priority.
  const formRestoredRef = useRef(false);
  useEffect(() => {
    if (formRestoredRef.current) return;
    if (!activeAccount) return;
    // Explicit deep-links win -- the user just clicked a "Send
    // ARCH" link from Token Detail, that intent supersedes a parked
    // form.
    if (presetAsset) return;
    formRestoredRef.current = true;
    const restoringFor = sendFlowTarget(activeAccount.id, state.network);
    (async () => {
      const ck = await loadSendForm({
        kind: "btc-arch-apl",
        accountId: activeAccount.id,
        network: state.network,
      });
      if (!ck || ck.form.kind !== "btc-arch-apl") return;
      // The account / network changed while the parked form loaded:
      // it belongs to the previous one.
      if (!sameSendFlowTarget(flowTargetRef.current, restoringFor)) return;
      const f = ck.form;
      // Validate the persisted asset before applying -- defensive
      // against schema drift / future asset additions.
      if (f.asset === "btc" || f.asset === "arch" || f.asset === "apl") {
        setAsset(f.asset as AssetType);
        setRecipient(f.asset === "btc" ? normalizeBtcAddress(f.recipient) : f.recipient);
        setAmount(f.amount);
        setBtcSendAll(f.asset === "btc" && f.sendAll === true);
        // APL token selection is two-phase: stash the mint here,
        // a separate effect (below) resolves it against tokensHeld
        // once that list finishes loading.
        pendingTokenMintRef.current = f.asset === "apl" ? f.selectedTokenMint : null;
        setStep(2);
      }
    })();
  }, [activeAccount?.id, presetAsset, state.network]);

  // Phase 2 of the restore: tokensHeld loads async; once it does,
  // resolve the persisted APL mint (pendingTokenMintRef) to its
  // TokenHolding so the form shows the right token chip + balance.
  useEffect(() => {
    const mint = pendingTokenMintRef.current;
    if (!mint || !tokensHeld.length) return;
    const match = tokensHeld.find((t) => t.mint === mint);
    if (match) setSelectedToken(match);
    pendingTokenMintRef.current = null;
  }, [tokensHeld]);

  // Save the form whenever its restorable fields change. We only
  // persist during the data-entry step (2) -- saving while on the
  // asset-picker (step 1) would store an empty form, and saving on
  // Review (3) / Complete (4) risks restoring to a state with a
  // stale prepared PSBT.
  useEffect(() => {
    if (!activeAccount) return;
    if (step !== 2) return;
    // Empty form isn't worth persisting -- avoids stomping a
    // legitimate parked form when the user briefly bounces to /send
    // and back.
    if (!asset && !recipient && !amount) return;
    void saveSendForm({
      form: {
        kind: "btc-arch-apl",
        asset: asset ?? null,
        selectedTokenMint: selectedToken?.mint ?? null,
        recipient,
        amount,
        ...(asset === "btc" && btcSendAll ? { sendAll: true } : {}),
      },
      accountId: activeAccount.id,
      network: state.network,
    });
  }, [step, asset, selectedToken?.mint, recipient, amount, btcSendAll, activeAccount?.id, state.network]);

  // Drop the parked form once a transaction broadcasts. We don't
  // want a successful send to leave its inputs lingering and
  // auto-fill them into the next send.
  useEffect(() => {
    if (step === 4) {
      void clearSendForm();
    }
  }, [step]);

  // Apply preset asset/mint once (deep link from Token Detail). Only triggers
  // on step 1 so we don't yank the user out of a flow they started.
  useEffect(() => {
    if (step !== 1 || !presetAsset) return;
    if (presetAsset === "apl" && presetMint) {
      const match = tokensHeld.find((t) => t.mint === presetMint);
      if (!match) return;
      setSelectedToken(match);
      setAsset("apl");
      setStep(2);
      setSearchParams({}, { replace: true });
    } else if (presetAsset === "arch") {
      setAsset("arch");
      setStep(2);
      setSearchParams({}, { replace: true });
    } else if (presetAsset === "btc") {
      setAsset("btc");
      setStep(2);
      setSearchParams({}, { replace: true });
    }
  }, [step, presetAsset, presetMint, tokensHeld, setSearchParams]);

  const signWithPasskey = useCallback(
    async (signingRequestId: string, payloadHex: string): Promise<HubSubmitOutcome> => {
      if (!activeAccount?.organizationId)
        throw new Error("Missing organization ID for passkey wallet");
      // Route through the session-stamped signer so the prompt the
      // user already accepted at unlock covers this signature too.
      // The signer's IndexedDbStamper signs the payload locally; we
      // hand the resulting (r||s) to the Hub which broadcasts the
      // server-side signing request.
      const signer = signerForAccount(activeAccount);
      const { signature64Hex } = await signer.signArchPayload({
        signingRequestId,
        payloadHex,
      });
      const client = await getClient();
      const externalUserId = await getExternalUserId();
      return await submitSigningRequestSafely(client, signingRequestId, {
        externalUserId,
        signature64Hex,
      });
    },
    [activeAccount]
  );

  const signWithExternalWallet = useCallback(
    async (signingRequestId: string, bip322Message: string): Promise<HubSubmitOutcome> => {
      if (!isExternalAccount(activeAccount)) {
        throw new Error("Active account is not an external wallet");
      }
      const adapter = getExternalWalletAdapter(activeAccount.externalProvider);
      setSignStatus(`Waiting for ${adapter.label} to sign…`);
      // Xverse rejects BIP-322 to_sign PSBTs over signPsbt, so sign the
      // locally-verified message with BIP-322 signMessage instead.
      const { signature } = await adapter.signMessage({
        address: activeAccount.btcAddress,
        message: bip322Message,
        network: state.network,
      });
      const signature64Hex = extractSchnorrHexFromWalletSignature(signature);
      setSignStatus("Submitting to Wallet Hub…");
      const client = await getClient();
      const externalUserId = await getExternalUserId();
      return await submitSigningRequestSafely(client, signingRequestId, {
        externalUserId,
        signature64Hex,
      });
    },
    [activeAccount, state.network],
  );

  const handlePrepareBtc = useCallback(
    async (
      opts?: {
        /** Override the fee tier to prepare against. Defaults to the
         *  picker's current selection. */
        feeTier?: FeeTierId;
        /** When true, leaves the existing review screen visible. */
        keepStep?: boolean;
      },
    ) => {
      if (!activeAccount || !recipient || !amount) return;
      // Only the latest prepare may touch state: tier clicks can
      // resolve out of order, and the user may leave the review
      // screen while one is in flight.
      const ticket = prepareGate.begin();
      const activeTierId = opts?.feeTier ?? feeTierId;
      const sendAll = btcSendAll;
      setPreparing(true);
      setError("");
      if (!opts?.keepStep) setBtcPrepare(null);
      try {
        const checked = checkBtcAddress(recipient, state.network);
        if (!checked.ok) {
          throw new Error(
            checked.reason === "wrong-network"
              ? `This address is for ${state.network === "mainnet" ? "Testnet" : "Mainnet"}.`
              : INVALID_BTC_ADDRESS_MESSAGE,
          );
        }
        const toAddress = checked.address;
        // Exact decimal parse: a float round-trip sent 1,235 sats for
        // "0.000012345" while the review showed the typed string.
        const amountSats = sendAll ? 0 : parseBtcAmountToSats(amount);
        // Dust threshold depends on the recipient's script type:
        // P2WPKH=294, P2TR/P2WSH=330, P2SH=540, P2PKH=546. The old
        // hardcoded 546 blocked legitimately-relayable small sends
        // to SegWit/Taproot recipients (which most modern wallets
        // are). dustThresholdForAddress() returns the canonical
        // post-segwit value matching Bitcoin Core's policy.
        // Send-all checks dust against the derived amount itself.
        const recipientDust = dustThresholdForAddress(toAddress);
        if (!sendAll && amountSats < recipientDust) {
          throw new Error(`Amount too small (minimum ${recipientDust} sats for this address type)`);
        }

        const target = sendFlowTarget(activeAccount.id, state.network)!;
        const fromAddress = identityAddress(activeAccount, state.network);
        if (!fromAddress) {
          throw new Error("This account has no Bitcoin address on this network. Switch networks to send from it.");
        }

        const indexer = await getIndexer();

        // Refresh the tier model alongside the prepare. The indexer
        // typically caches fee estimates for a few seconds, so this
        // is cheap even when called more than once per Send flow. We
        // use the freshly-fetched tiers to derive the rate so the
        // picker UI and the actual PSBT never disagree.
        let nextTiers = feeTiers;
        try {
          const estimates = await indexer.getBtcFeeEstimates();
          nextTiers = buildFeeTiers(estimates);
          if (prepareGate.isCurrent(ticket)) setFeeTiers(nextTiers);
        } catch {
          /* fall back to previously-resolved tiers */
        }

        const feeRate = tierById(nextTiers, activeTierId).satPerVbyte;

        const built = sendAll
          ? await buildSendAllPsbt({ indexer, fromAddress, toAddress, feeRate })
          : await buildUnsignedPsbt({
              indexer,
              fromAddress,
              toAddress,
              amountSats,
              feeRate,
            });
        if (!prepareGate.isCurrent(ticket)) return;
        setBtcPrepare({
          psbtHex: built.psbt.toHex(),
          psbtBase64: built.psbt.toBase64(),
          amountSats: built.amountSats,
          toAddress: built.toAddress,
          feeSats: built.feeSats,
          feeRate: built.feeRate,
          changeSats: built.changeSats,
          inputCount: built.inputCount,
          feeTierId: activeTierId,
          sendAll,
          fromAddress,
          target,
        });
        setReview({ target, account: activeAccount });
        if (!opts?.keepStep) setStep(3);
      } catch (err: any) {
        if (!prepareGate.isCurrent(ticket)) return;
        const message = err?.message || "Failed to prepare transaction";
        const prepared = btcPrepareRef.current;
        if (opts?.keepStep && prepared) {
          // The PSBT on screen is still the old tier's; put the picker
          // back on it so what's shown is what would be signed.
          const keptTier = feeTierAfterFailedPrepare(activeTierId, prepared);
          setFeeTierId(keptTier);
          const tried = tierById(feeTiers, activeTierId).label;
          const kept = tierById(feeTiers, keptTier).label;
          setError(`Couldn't switch to the ${tried} fee: ${message.replace(/\.?$/, ".")} The fee is still ${kept}.`);
        } else {
          setError(message);
        }
      } finally {
        if (prepareGate.isCurrent(ticket)) setPreparing(false);
      }
    },
    [activeAccount, recipient, amount, btcSendAll, state.network, feeTiers, feeTierId, prepareGate],
  );

  /** Drop any in-flight prepare, e.g. when leaving the review screen. */
  const cancelBtcPrepare = useCallback(() => {
    prepareGate.cancel();
    setPreparing(false);
  }, [prepareGate]);

  /**
   * User picked a different fee priority on the review screen.
   * Re-prepare the PSBT at the new rate without flipping the step or
   * blanking the existing preview, so the user sees the new fee
   * appear in place. UTXO selection runs again because a higher rate
   * can require an additional input.
   */
  const handleSelectFeeTier = useCallback(
    (next: FeeTierId) => {
      setFeeTierId(next);
      void handlePrepareBtc({ feeTier: next, keepStep: true });
    },
    [handlePrepareBtc],
  );

  const handleBtcSign = useCallback(async () => {
    if (!activeAccount || !btcPrepare) return;
    // Never sign a PSBT that doesn't match the tier on screen, or one
    // that's about to be replaced by an in-flight re-prepare.
    if (!canSignPreparedBtc({ preparing, prepared: btcPrepare, selectedTierId: feeTierId })) return;
    // Never sign a PSBT built for another account / network: its inputs
    // would be the other account's UTXOs.
    const target = sendFlowTarget(activeAccount.id, state.network)!;
    if (
      !sameSendFlowTarget(btcPrepare.target, target) ||
      btcPrepare.fromAddress !== identityAddress(activeAccount, state.network)
    ) {
      resetForSwitch(sendFlowSwitchNotice(sendFlowSwitch(btcPrepare.target, target) ?? "account"));
      return;
    }
    sendInFlightRef.current = target;
    let sent = false;
    setLoading(true);
    setError("");
    try {
      const isTestnet = state.network === "testnet4";
      const network = isTestnet ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;

      // Two signing paths: external (Xverse / UniSat)
      // and internal (Turnkey passkey / email session). The PSBT we
      // built locally is the same for both; only the signer differs.
      // We always finalize and broadcast through our indexer so our
      // own pending-UTXO view stays in sync regardless of who signed.
      let signedPsbtBase64: string;
      if (isExternalAccount(activeAccount)) {
        const adapter = getExternalWalletAdapter(activeAccount.externalProvider);
        setSignStatus(`Waiting for ${adapter.label} to sign…`);
        const inputIndexes = Array.from({ length: btcPrepare.inputCount }, (_, i) => i);
        const signed = await adapter.signBtcPsbt({
          address: activeAccount.btcAddress,
          psbtBase64: btcPrepare.psbtBase64,
          network: state.network,
          inputIndexes,
        });
        signedPsbtBase64 = signed.signedPsbtBase64;
      } else {
        if (!activeAccount.organizationId)
          throw new Error("Missing organization ID for this wallet");
        setSignStatus("Signing transaction…");
        // Locally-built PSBT, session-stamped signer. The signer
        // figures out whether the active session was bootstrapped via
        // WebAuthn (passkey) or OTP (email); the call site doesn't
        // need to care.
        const { signedPsbtHex } = await signerForAccount(activeAccount).signPsbt({
          psbtHex: btcPrepare.psbtHex,
        });
        signedPsbtBase64 = hexToBase64(signedPsbtHex);
      }

      setSignStatus("Broadcasting transaction…");
      const rawTxHex = finalizeSignedPsbt(signedPsbtBase64, network);

      const indexer = await getIndexer();
      const txid = await broadcastOrReconcile(indexer, rawTxHex);
      sent = true;
      setTxResult({ txid, rawTxid: txid, network: state.network });
      void addRecentRecipient({ address: normalizeBtcAddress(recipient), asset: "btc", network: state.network });

      // Fire a system notification so users see the outcome even
      // after closing the popup. Click opens the mempool.space
      // explorer for this tx. Amount-only message; no recipient.
      void notifyTxBroadcast({
        title: "Bitcoin transfer broadcast",
        message: `${formatBtc(btcPrepare.amountSats)} sent`,
        explorerUrl: buildExplorerUrl({ kind: "btc", txid, network: state.network }),
      });

      setStep(4);
    } catch (err: any) {
      setError(err.message || "Transaction signing failed");
      if (!isUserRejection(err)) {
        void notifyTxFailed({
          title: "Bitcoin transfer failed",
          message: err?.message ? String(err.message).slice(0, 200) : "Broadcast failed",
        });
      }
    } finally {
      setLoading(false);
      setSignStatus(null);
      finishSend(target, sent);
    }
  }, [activeAccount, btcPrepare, preparing, feeTierId, state.network, recipient, addRecentRecipient, resetForSwitch, finishSend]);

  const handleSubmit = useCallback(async () => {
    if (!activeAccount) return;
    // Defence in depth for the switch effect: only sign for the account
    // and network this review was built for.
    let startedFor = sendFlowTarget(activeAccount.id, state.network)!;
    if (!review || !sameSendFlowTarget(review.target, startedFor)) {
      const change = review ? sendFlowSwitch(review.target, startedFor) : null;
      resetForSwitch(change ? sendFlowSwitchNotice(change) : "This review is out of date — review again.");
      return;
    }
    if (isExternalAccount(activeAccount) && (await reopenForExternalSigning("/send"))) return;

    if (asset === "btc") {
      return handleBtcSign();
    }
    if (!reviewRecipient) {
      setError("Recipient is no longer resolved. Return and review the address again.");
      return;
    }

    sendInFlightRef.current = startedFor;
    let sent = false;
    setLoading(true);
    setError("");
    setSignStatus("Preparing signing request…");
    try {
      // Exact decimal parse; a float round-trip loses lamports above ~9M ARCH.
      const archLamports = asset === "arch" ? parseArchAmountToLamports(amount).toString() : "0";
      const aplRawAmount =
        asset === "apl" && selectedToken
          ? parseTokenDisplayAmountToRaw(amount, selectedToken.decimals)
          : null;
      if (asset === "apl" && selectedToken && aplRawAmount) {
        const availableRaw = parseRawTokenAmount(selectedToken.rawAmount);
        if (aplRawAmount > availableRaw) throw new Error("Insufficient token balance");
      }

      // Money/signing routes require a per-user Wallet Hub session.
      // Direct sends previously relied on the unlock-time best-effort
      // mint, so this path could reach Review successfully and then
      // fail with a missing-session 401. Prepare the signing session
      // and await the Hub token immediately before the enforced calls.
      await ensureSigningSessionForAccount(activeAccount);
      const externalUserId = await getExternalUserId();
      await reconcileHubResourceId(activeAccount);
      // getClient() caches per Hub config, so after a config reset the
      // retry below must connect again rather than reuse this client.
      const connectHub = async () => {
        const c = await getClient();
        c.setSessionSigner(
          buildSessionSigner(activeAccount, externalUserId, state.network),
        );
        await mintHubSessionWithRecovery(activeAccount, state.network, {
          onRecovery: () => setSignStatus("Refreshing signing session…"),
        });
        setSignStatus("Preparing signing request…");
        return c;
      };
      let client = await connectHub();

      const submitViaHub = async (): Promise<HubSubmitOutcome> => {
        const { action, intent } = buildSendHubAction(
          asset === "apl" && selectedToken
            ? {
                asset: "apl",
                mintAddress: selectedToken.mint,
                toAddress: reviewRecipient,
                amount: aplRawAmount!.toString(),
                sourceTokenAccount: selectedToken.tokenAccount,
                decimals: selectedToken.decimals,
              }
            : { asset: "arch", toAddress: reviewRecipient, lamports: archLamports },
        );

        const sr = await client.createSigningRequest({
          externalUserId,
          signer: isExternalAccount(activeAccount)
            ? {
                kind: "external",
                taprootAddress: activeAccount.btcAddress,
                publicKeyHex: activeAccount.publicKeyHex || undefined,
              }
            : { kind: "turnkey", resourceId: activeAccount.turnkeyResourceId },
          action,
        });
        const verified = verifyHubSigningRequest({
          intent,
          account: activeAccount,
          payloadToSign: sr.payloadToSign,
          display: sr.display,
        });

        if (isExternalAccount(activeAccount)) {
          const bip322Message = verified.bip322Message;
          if (!bip322Message) throw new Error("No BIP-322 message available for external wallet signing");
          return await signWithExternalWallet(sr.signingRequestId, bip322Message);
        }

        // Unified local-sign path for both passkey and email wallets.
        // The session-stamped signer takes care of whichever bootstrap
        // (WebAuthn or OTP) opened the IndexedDB session; the Hub
        // never sees the signing key.
        return await signWithPasskey(sr.signingRequestId, verified.payloadHex);
      };

      let outcome: HubSubmitOutcome;
      try {
        outcome = await submitViaHub();
      } catch (err) {
        if (isWalletHubAuthError(err)) {
          await resetHubConfigToDefaults();
          client = await connectHub();
        } else if (
          isWalletHubUnknownResourceError(err) &&
          !isExternalAccount(activeAccount) &&
          activeAccount.authMethod !== "email"
        ) {
          const client = await getClient();
          const registered = await client.registerExistingPasskeyWallet({
            externalUserId: await getExternalUserId(),
            organizationId: activeAccount.organizationId,
            defaultAddress: activeAccount.btcAddress,
            defaultPublicKeyHex: activeAccount.publicKeyHex,
            label: activeAccount.label,
          });
          // Same account under its new Hub id: not a switch.
          startedFor = sendFlowTarget(registered.resourceId, state.network)!;
          flowTargetRef.current = startedFor;
          sendInFlightRef.current = startedFor;
          const migrated = startedFor;
          setReview((r) => (r ? { ...r, target: migrated } : r));
          await walletStore.updateAccount(activeAccount.id, {
            id: registered.resourceId,
            turnkeyResourceId: registered.resourceId,
            organizationId: registered.organizationId,
          });
          activeAccount.id = registered.resourceId;
          activeAccount.turnkeyResourceId = registered.resourceId;
          activeAccount.organizationId = registered.organizationId;
        } else {
          throw err;
        }
        outcome = await submitViaHub();
      }

      // Only a definitive failure is an error. A transfer that may have
      // gone through moves on to "Submitted — confirming" below, so the
      // user is never invited to sign it again.
      if (outcome.kind === "failed") throw new Error(outcome.message);
      sent = true;
      const txid = outcome.txid;
      setArchOutcome({ ...outcome, network: state.network });
      setArchPollDone(false);
      setTxResult(txid ? { txid: formatArchId(txid), rawTxid: txid, network: state.network } : null);
      if (asset === "apl" || asset === "arch") {
        void addRecentRecipient({
          address: reviewRecipient,
          asset,
          network: state.network,
          mint: asset === "apl" ? selectedToken?.mint : undefined,
          label:
            recipientResolution.result?.source === "arch-name"
              ? recipientResolution.result.name
              : undefined,
        });
      }

      // Amount-formatting matches the on-screen success card: ARCH
      // amounts use formatArch on the raw lamports we just submitted,
      // and APL amounts reuse the token's display formatter so the
      // notification matches what History will show on next sync.
      const notifMessage =
        asset === "apl" && selectedToken
          ? `${formatTokenAmount(Number(aplRawAmount!), selectedToken.decimals)} ${selectedToken.symbol || "APL"} sent`
          : `${formatArch(archLamports)} ARCH sent`;
      const confirmed = outcome.kind === "succeeded";
      void notifyTxBroadcast({
        title: confirmed
          ? asset === "apl" ? "Token transfer broadcast" : "ARCH transfer broadcast"
          : asset === "apl" ? "Token transfer submitted" : "ARCH transfer submitted",
        message: confirmed ? notifMessage : `${notifMessage} — confirming`,
        ...(txid ? { explorerUrl: buildExplorerUrl({ kind: "arch", txid, network: state.network }) } : {}),
      });

      setStep(4);
    } catch (err: any) {
      if (err instanceof EmailSessionNeededError) {
        setError("");
        setOtpAccount(err.account);
        return;
      }
      setError(formatWalletHubError(err, "Transaction failed"));
      if (!isUserRejection(err)) {
        void notifyTxFailed({
          title: asset === "apl" ? "Token transfer failed" : "ARCH transfer failed",
          message: err?.message ? String(err.message).slice(0, 200) : "Broadcast failed",
        });
      }
    } finally {
      setLoading(false);
      setSignStatus(null);
      finishSend(startedFor, sent);
    }
  }, [activeAccount, asset, selectedToken, reviewRecipient, amount, signWithPasskey, signWithExternalWallet, handleBtcSign, addRecentRecipient, state.network, recipientResolution.result, review, resetForSwitch, finishSend]);

  const handleOtpReady = useCallback(() => {
    setOtpAccount(null);
    void handleSubmit();
  }, [handleSubmit]);

  // Follow a submitted-but-unconfirmed Arch transfer. The Hub's GET
  // reconciles it against the chain by txid.
  const pendingArchRequestId =
    step === 4 && archOutcome?.kind === "pending" && !archPollDone
      ? archOutcome.signingRequestId
      : null;
  useEffect(() => {
    if (!pendingArchRequestId || !archOutcome) return;
    const controller = new AbortController();
    (async () => {
      const client = await getClient();
      const next = await pollSigningRequestOutcome(client, archOutcome, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setArchOutcome({ ...next, network: archOutcome.network });
      if (next.txid) setTxResult({ txid: formatArchId(next.txid), rawTxid: next.txid, network: archOutcome.network });
      if (next.kind === "pending") setArchPollDone(true);
      if (next.kind === "failed") {
        void notifyTxFailed({
          title: asset === "apl" ? "Token transfer failed" : "ARCH transfer failed",
          message: next.message.slice(0, 200),
        });
      }
    })().catch(() => {
      if (!controller.signal.aborted) setArchPollDone(true);
    });
    return () => controller.abort();
    // Keyed on the request id only: archOutcome is the starting point,
    // and the poll's own updates must not restart it.
  }, [pendingArchRequestId]);

  const resetFlow = useCallback(() => {
    setStep(1);
    setAsset(null);
    setSelectedToken(null);
    setRecipient("");
    setReviewRecipient(null);
    setRecipientResolution({ status: "idle", result: null });
    setAmount("");
    setError("");
    setTxResult(null);
    setArchOutcome(null);
    setArchPollDone(false);
    setBtcPrepare(null);
    setReview(null);
    setSwitchNotice(null);
    setBtcAmountMode("btc");
    setBtcUsdAmount("");
    setBtcSendAll(false);
    // The form has been intentionally reset -- drop any parked
    // checkpoint so reopening the popup lands on the asset-picker
    // instead of restoring stale fields.
    void clearSendForm();
  }, []);


  if (otpAccount) {
    return (
      <div className="send-form-shell">
        <SessionBootstrapper
          account={otpAccount}
          onReady={handleOtpReady}
          onCancel={() => setOtpAccount(null)}
        />
      </div>
    );
  }

  // Watch-only accounts cannot sign or broadcast. Refuse at the
  // page level so the user never gets a partially-filled form they
  // can't actually submit.
  if (activeAccount && isWatchAccount(activeAccount)) {
    return (
      <>
        <div className="page-header" style={{ marginBottom: 18 }}>
          <h2 className="page-title">Send</h2>
          <div className="page-subtitle">This wallet is read-only.</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 13, lineHeight: 1.5 }}>
            <strong>{activeAccount.label}</strong> is a watch-only address. The
            wallet can see its balance and history but cannot sign transactions.
            <br />
            <br />
            To send funds from this address, switch to a wallet that holds the
            signing key (a passkey, email, or linked external wallet).
          </div>
        </div>
        <button
          className="btn btn-secondary btn-full"
          style={{ marginTop: 16 }}
          onClick={() => navigate("/dashboard")}
        >
          Back to dashboard
        </button>
      </>
    );
  }

  // Step 1: Choose asset
  const btcRecipient = checkBtcAddress(recipient, state.network);

  if (step === 1) {
    return (
      <>
        <div className="page-header" style={{ marginBottom: 18 }}>
          <h2 className="page-title">Send</h2>
          <div className="page-subtitle">Choose which asset you want to send.</div>
        </div>
        {switchNotice && <div className="warning-banner" role="status">{switchNotice}</div>}
        {error && <ErrorBanner message={error} />}
        <div className="send-asset-list">
          <button
            className="card send-asset-card"
            onClick={() => {
              setAsset("btc");
              setStep(2);
            }}
          >
            <div className="asset-row send-asset-row">
              {renderAssetIcon("btc", null)}
              <div className="asset-info">
                <div className="asset-name">Bitcoin</div>
                <div className="asset-sub">BTC</div>
              </div>
              <div className="send-asset-balance-wrap">
                <div className="send-asset-balance-label">Available</div>
                <div className="send-asset-balance">
                  {btcLoaded
                    ? formatBtc(btcConfirmed + btcPending)
                    : "Loading..."}
                </div>
                {btcLoaded && btcUsdSubtitle(btcConfirmed + btcPending, btcUsd) && (
                  <div className="send-asset-usd">
                    {btcUsdSubtitle(btcConfirmed + btcPending, btcUsd)}
                  </div>
                )}
                {btcLoaded && btcPending !== 0 && (
                  <div className={`send-asset-pending ${btcPending > 0 ? "incoming" : "outgoing"}`}>
                    {btcPending > 0 ? "+" : ""}{(btcPending / 1e8).toFixed(8)} pending
                  </div>
                )}
              </div>
            </div>
          </button>
          <button className="card send-asset-card" onClick={() => { setAsset("arch"); setStep(2); }}>
            <div className="asset-row send-asset-row">
              {renderAssetIcon("arch", null)}
              <div className="asset-info">
                <div className="asset-name">ARCH</div>
                <div className="asset-sub">Native gas token</div>
              </div>
              <div className="send-asset-balance-wrap">
                <div className="send-asset-balance-label">Available</div>
                <div className="send-asset-balance">{archBalance !== null ? formatArch(archBalance) : "Loading..."}</div>
              </div>
            </div>
          </button>
          {tokensHeld.map((tk) => {
            const balanceUsd = tokenBalanceUsdLabel(tk, state.network, btcUsd);
            return (
              <button
                key={tk.mint}
                className="card send-asset-card"
                onClick={() => { setSelectedToken(tk); setAsset("apl"); setStep(2); }}
              >
                <div className="asset-row send-asset-row">
                  {renderAssetIcon("apl", tk)}
                  <div className="asset-info">
                    <div className="asset-name">{tk.name || "APL Token"}</div>
                    <div className="asset-sub">{tk.symbol || "APL Token"}</div>
                  </div>
                  <div className="send-asset-balance-wrap">
                    <div className="send-asset-balance-label">Available</div>
                    <div className="send-asset-balance">{tk.uiAmount} {tk.symbol ? tk.symbol : ""}</div>
                    {balanceUsd && <div className="send-asset-usd">{balanceUsd}</div>}
                  </div>
                </div>
              </button>
            );
          })}
          {tokensHeld.length === 0 && (
            <div className="card send-asset-card send-asset-card-disabled">
              <div className="asset-row send-asset-row">
                {renderAssetIcon("apl", null)}
                <div className="asset-info">
                  <div className="asset-name">APL Tokens</div>
                  <div className="asset-sub">No tokens held</div>
                </div>
              </div>
            </div>
          )}
        </div>
      </>
    );
  }

  // Step 2: Enter details
  if (step === 2) {
    const meta = asset ? ASSET_META[asset] : ASSET_META.arch;
    const handleReview = () => {
      setError("");
      setSwitchNotice(null);
      if (asset === "btc") {
        handlePrepareBtc();
        return;
      }
      if (recipientResolution.status !== "resolved") {
        setError(
          isArchName(recipient) && !isAnsEnabledForNetwork(state.network)
            ? "Arch Name Service is not available on mainnet yet."
            : "Enter a valid Arch address or a resolvable .arch name.",
        );
        return;
      }
      setReviewRecipient(recipientResolution.result.address);
      if (activeAccount) {
        setReview({ target: sendFlowTarget(activeAccount.id, state.network)!, account: activeAccount });
      }
      if (asset === "apl" && selectedToken) {
        try {
          const rawAmount = parseTokenDisplayAmountToRaw(amount, selectedToken.decimals);
          const availableRaw = parseRawTokenAmount(selectedToken.rawAmount);
          if (rawAmount > availableRaw) throw new Error("Insufficient token balance");
          setStep(3);
        } catch (err: any) {
          setError(err.message || "Enter a valid token amount");
        }
      } else if (asset === "arch") {
        try {
          parseArchAmountToLamports(amount);
          setStep(3);
        } catch (err: any) {
          setError(err.message || "Enter a valid ARCH amount");
        }
      } else {
        setStep(3);
      }
    };

    const assetLabel = asset === "apl" && selectedToken
      ? (selectedToken.symbol || selectedToken.name || "APL Token")
      : meta.label;
    const assetSub = asset === "btc"
      ? "Bitcoin"
      : asset === "arch"
        ? "Native gas token"
        : selectedToken?.name || "APL token";
    // Effective max for a BTC send is `confirmed - protected` (sats
    // locked in inscriptions/runes can't be moved by a plain send).
    // Pending is excluded too -- prepareBtcSend only walks confirmed
    // UTXOs, so a MAX based on pending would always fail.
    const btcSpendableSats = Math.max(0, btcConfirmed - btcProtected);
    // Show spendable as the headline figure for BTC. If protected
    // sats exist, append a "+0.001 BTC locked" tail so the user
    // understands the gap between this number and their dashboard
    // balance.
    const availableValue = asset === "btc" && btcLoaded
      ? (btcProtected > 0
          ? `${(btcSpendableSats / 1e8).toFixed(8)} BTC spendable (+${(btcProtected / 1e8).toFixed(8)} locked in inscriptions/runes)`
          : `${((btcConfirmed + btcPending) / 1e8).toFixed(8)} BTC`)
      : asset === "arch" && archBalance
        ? formatArch(archBalance)
        : asset === "apl" && selectedToken
          ? `${selectedToken.uiAmount} ${selectedToken.symbol || ""}`.trim()
          : "—";
    const availableUsd = asset === "apl" && selectedToken
      ? tokenBalanceUsdLabel(selectedToken, state.network, btcUsd)
      : null;
    const showMax = (asset === "btc" && btcLoaded && btcSpendableSats > 0)
      || (asset === "arch" && archBalance && Number(archBalance) > 0)
      || (
        asset === "apl"
        && selectedToken !== null
        && parseRawTokenAmount(selectedToken.rawAmount) > 0n
      );
    const handleMax = () => {
      if (asset === "btc") {
        // Send everything: the fee comes out of this amount, and the
        // exact figure is computed at review for the chosen fee tier.
        const maxBtc = rawTokenAmountToInput(String(btcSpendableSats), 8);
        setBtcSendAll(true);
        setAmount(maxBtc);
        if (btcAmountMode === "usd") {
          setBtcUsdAmount(btcInputToUsd(maxBtc, btcUsd));
        }
      } else if (asset === "arch" && archBalance) {
        // The signer set (and so the fee) doesn't depend on the recipient.
        const archAddress = activeAccount?.archAddress;
        const fee = feeChargedTo(
          hubIntentFee({ type: "arch.transfer", toAddress: archAddress ?? "", lamports: "0" }, archAddress),
          archAddress,
        );
        const balance = parseU64DecimalString(archBalance);
        if (fee !== null && balance !== null) {
          setAmount(rawTokenAmountToInput(String(balance > fee ? balance - fee : 0n), 9));
        }
      } else if (asset === "apl" && selectedToken) {
        setAmount(
          rawTokenAmountToInput(selectedToken.rawAmount, selectedToken.decimals),
        );
      }
    };
    const typedBtcSats = asset === "btc" ? tryParseBtcAmountToSats(amount) : null;
    const btcUsdLine = typedBtcSats !== null
      ? btcUsdSubtitle(typedBtcSats, btcUsd)
      : null;
    // Flag input more precise than the asset supports instead of
    // silently rounding it at signing time.
    const amountDecimals = asset === "btc" ? 8 : asset === "arch" ? 9 : selectedToken?.decimals ?? null;
    const amountPrecisionError =
      amountDecimals !== null && /\.\d+$/.test(amount.trim()) &&
      amount.trim().split(".")[1]!.length > amountDecimals
        ? `${asset === "apl" ? (selectedToken?.symbol || "This token") : meta.unit} supports up to ${amountDecimals} decimal places.`
        : null;
    const sendAllActive = asset === "btc" && btcSendAll;
    const amountInputValue =
      asset === "btc" && btcAmountMode === "usd" ? btcUsdAmount : amount;
    const handleAmountChange = (value: string) => {
      setBtcSendAll(false);
      if (asset === "btc" && btcAmountMode === "usd") {
        setBtcUsdAmount(value);
        setAmount(usdInputToBtc(value, btcUsd));
        return;
      }
      setAmount(value);
    };
    const toggleBtcAmountMode = () => {
      if (btcAmountMode === "btc") {
        setBtcUsdAmount(btcInputToUsd(amount, btcUsd));
        setBtcAmountMode("usd");
      } else {
        setBtcAmountMode("btc");
      }
    };
    const btcAmountHint =
      asset !== "btc" || typedBtcSats === null
        ? null
        : sendAllActive
          ? "Sending your full spendable balance. The network fee is deducted from it; you'll see the exact amount on the next screen."
          : btcAmountMode === "usd"
          ? `≈ ${amount} BTC`
          : btcUsdLine
            ? `≈ ${btcUsdLine}`
            : null;
    const tokenAmountUsd =
      asset === "apl" && selectedToken
        ? tokenSendUsdLabel(selectedToken, amount, state.network, btcUsd)
        : null;
    const amountHint = asset === "btc"
      ? btcAmountHint
      : tokenAmountUsd
        ? `≈ ${tokenAmountUsd}`
        : null;

    // Recent recipients for the current asset / network / mint context.
    // The store keeps them MRU-sorted; we cap to 6 here to keep the chip
    // strip from overflowing the form column.
    const recentMatches = (state.recentRecipients || [])
      .filter((r) => {
        if (r.network !== state.network) return false;
        if (asset === "btc") return r.asset === "btc";
        if (asset === "arch") return r.asset === "arch";
        if (asset === "apl") {
          return r.asset === "apl" && r.mint === selectedToken?.mint;
        }
        return false;
      })
      .slice(0, 6);

    return (
      <div className="send-form-shell">
        <BackBar onBack={() => { cancelBtcPrepare(); setSwitchNotice(null); setStep(1); }} />
        <div className="page-header">
          <h2 className="page-title">Send {assetLabel}</h2>
          <div className="page-subtitle">Enter the recipient address and the amount to send.</div>
        </div>

        <div className="asset-summary-chip">
          {renderAssetIcon(asset, asset === "apl" ? selectedToken : null)}
          <div className="asset-summary-chip-info">
            <div className="asset-summary-chip-name">{assetLabel}</div>
            <div className="asset-summary-chip-sub">{assetSub}</div>
          </div>
          <div className="asset-summary-chip-balance">
            <div className="asset-summary-chip-balance-label">Available</div>
            <div className="asset-summary-chip-balance-value">{availableValue}</div>
            {availableUsd && <div className="send-asset-usd">{availableUsd}</div>}
          </div>
        </div>

        {switchNotice && <div className="warning-banner" role="status">{switchNotice}</div>}
        {error && <ErrorBanner message={error} />}

        <div className="form-field">
          <div className="form-field-header">
            <label className="form-field-label" htmlFor="send-recipient">
              Recipient address
            </label>
            {recentMatches.length > 0 && (
              <span className="form-field-meta">{recentMatches.length} recent</span>
            )}
          </div>
          <div className="form-field-input">
            <input
              id="send-recipient"
              placeholder={asset === "btc" ? "tb1p…" : "Base58 address"}
              value={recipient}
              onChange={(e) =>
                setRecipient(asset === "btc" ? normalizeBtcAddress(e.target.value) : e.target.value)
              }
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              className="qr-scan-btn"
              onClick={() => setShowQrScanner(true)}
              title="Scan QR code"
              aria-label="Scan QR code"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="6" height="6" rx="1" />
                <rect x="15" y="3" width="6" height="6" rx="1" />
                <rect x="3" y="15" width="6" height="6" rx="1" />
                <path d="M15 15h2v2h-2zM19 19h2v2h-2zM15 19h2v2h-2zM19 15h2v2h-2z" />
              </svg>
            </button>
          </div>
          {showQrScanner && (
            <QrScanner
              onResult={(text) => {
                setRecipient(asset === "btc" ? normalizeBtcAddress(text) : text);
                setShowQrScanner(false);
              }}
              onClose={() => setShowQrScanner(false)}
            />
          )}
          {asset === "btc" && recipient.trim() && isWrongNetworkAddress(recipient.trim(), state.network) && (
            <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
              This address looks like {detectBtcNetwork(recipient.trim()) === "mainnet" ? "Mainnet" : "Testnet"} but you are on {state.network === "mainnet" ? "Mainnet" : "Testnet"}. Sending will fail or burn funds.
            </div>
          )}
          {asset === "btc" && btcRecipient.reason === "invalid" && btcAddressReady(btcRecipient.address) && (
            <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
              {INVALID_BTC_ADDRESS_MESSAGE}
            </div>
          )}
          {asset !== "btc" && recipientResolution.status === "resolving" && (
            <div className="form-field-hint">Resolving recipient…</div>
          )}
          {asset !== "btc" && recipientResolution.status === "resolved" && (
            <div className="form-field-hint mono">
              {recipientResolution.result.source === "arch-name" ? "Resolved: " : "Address: "}
              {recipientResolution.result.address}
            </div>
          )}
          {asset !== "btc" && recipientResolution.status === "invalid" && (
            <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
              {isArchName(recipient) && !isAnsEnabledForNetwork(state.network)
                ? "Arch Name Service is not available on mainnet yet."
                : "Unresolved name or invalid Arch address."}
            </div>
          )}
          {recentMatches.length > 0 && (
            <div className="recent-recipients" role="list" aria-label="Recent recipients">
              {recentMatches.map((r) => {
                const selected = recipient.trim() === r.address;
                return (
                  <div
                    key={`${r.address}-${r.mint || ""}`}
                    className={`recent-chip${selected ? " selected" : ""}`}
                    role="listitem"
                  >
                    <button
                      type="button"
                      className="recent-chip-fill"
                      onClick={() => setRecipient(r.address)}
                      title={`${r.address}\nUsed ${r.useCount}x • ${new Date(r.lastUsedAt).toLocaleDateString()}`}
                    >
                      <span className="recent-chip-address mono">
                        {truncateAddress(r.address, 6)}
                      </span>
                      {r.useCount > 1 && (
                        <span className="recent-chip-count">×{r.useCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="recent-chip-remove"
                      aria-label="Remove from recents"
                      title="Remove from recents"
                      onClick={() => void removeRecentRecipient({
                        address: r.address,
                        asset: r.asset,
                        network: r.network,
                        mint: r.mint,
                      })}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="form-field">
          <div className="form-field-header">
            <label className="form-field-label" htmlFor="send-amount">
              Amount
            </label>
            <span className="form-field-meta">
              Available <strong>{availableValue}</strong>
            </span>
          </div>
          <div className="form-field-input form-field-input--amount">
            <input
              id="send-amount"
              type="number"
              step={
                asset === "btc" && btcAmountMode === "usd"
                  ? "0.01"
                  : asset === "btc"
                    ? "0.00000001"
                    : asset === "arch"
                      ? "0.0001"
                      : tokenInputStep(selectedToken?.decimals ?? 0)
              }
              placeholder="0.00"
              value={amountInputValue}
              onChange={(e) => handleAmountChange(e.target.value)}
              inputMode="decimal"
            />
            <span className="form-field-suffix">
              {asset === "btc" && btcAmountMode === "usd"
                ? "USD"
                : asset === "apl"
                  ? (selectedToken?.symbol || meta.unit)
                  : meta.unit}
            </span>
            {asset === "btc" && btcUsd !== null && (
              <button
                type="button"
                className="form-field-action"
                onClick={toggleBtcAmountMode}
                aria-label={
                  btcAmountMode === "btc"
                    ? "Enter amount in US dollars"
                    : "Enter amount in bitcoin"
                }
                title={
                  btcAmountMode === "btc"
                    ? "Enter amount in US dollars"
                    : "Enter amount in bitcoin"
                }
              >
                {btcAmountMode === "btc" ? "$ USD" : "₿ BTC"}
              </button>
            )}
            {showMax && (
              <button type="button" className="form-field-action" onClick={handleMax}>
                MAX
              </button>
            )}
          </div>
          {amountPrecisionError ? (
            <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
              {amountPrecisionError}
            </div>
          ) : amountHint && (
            <div className="form-field-hint">{amountHint}</div>
          )}
        </div>

        {asset === "btc" && btcPending !== 0 && (
          <div className="form-field-pending">
            <span style={{ color: "var(--warning)", fontSize: 14 }}>⏳</span>
            <span>
              Includes <strong>{(btcPending / 1e8).toFixed(8)} BTC</strong> unconfirmed.
            </span>
          </div>
        )}

        <button
          className="btn btn-primary btn-full"
          disabled={
            !recipient ||
            !amount ||
            amountPrecisionError !== null ||
            preparing ||
            (asset === "btc" && !btcRecipient.ok) ||
            (asset !== "btc" && recipientResolution.status !== "resolved")
          }
          onClick={handleReview}
        >
          {preparing ? "Preparing…" : "Review"}
        </button>
      </div>
    );
  }

  // Step 3: Review & confirm
  if (step === 3) {
    const meta = asset ? ASSET_META[asset] : ASSET_META.arch;
    // BTC renders what the PSBT pays (for MAX that's total - fee);
    // ARCH renders the exact lamports that will be signed.
    const amountSats = asset === "btc" ? btcPrepare?.amountSats ?? 0 : 0;
    const archLamports = asset === "arch" ? tryParseArchAmountToLamports(amount) : null;
    const aplRawAmount =
      asset === "apl" && selectedToken
        ? tryParseTokenDisplayAmountToRaw(amount, selectedToken.decimals)
        : null;

    // While a send is in flight the header may already show another
    // account; the review keeps showing the one it signs with.
    const reviewAccount = review?.account ?? activeAccount;
    const reviewIsTestnet = (review?.target.network ?? state.network) === "testnet4";
    const reviewAssetLabel = asset === "apl" && selectedToken
      ? (selectedToken.symbol || selectedToken.name || "APL")
      : meta.label;
    const amountPrimary = asset === "btc"
      ? `${rawTokenAmountToInput(String(amountSats), 8) || "0"} BTC`
      : asset === "arch"
        ? archLamports !== null
          ? `${rawTokenAmountToInput(archLamports.toString(), 9)} ARCH`
          : "Invalid amount"
        : selectedToken
          ? `${amount} ${selectedToken.symbol || "APL"}`
          : amount;
    const tokenAmountUsd =
      asset === "apl" && selectedToken
        ? tokenSendUsdLabel(selectedToken, amount, state.network, btcUsd)
        : null;
    const amountSubline = asset === "arch" && archLamports !== null
      ? `${archLamports.toLocaleString()} lamports`
      : asset === "btc" && amountSats > 0
        ? `${amountSats.toLocaleString()} sats${btcPrepare?.sendAll ? " · full balance minus fee" : ""}`
        : tokenAmountUsd
          ? `≈ ${tokenAmountUsd}`
          : asset === "apl" && aplRawAmount !== null
            ? `${aplRawAmount.toLocaleString()} raw units`
            : null;

    return (
      <div className="send-form-shell">
        <BackBar onBack={() => { cancelBtcPrepare(); setStep(2); setBtcPrepare(null); setReview(null); }} />
        <div className="page-header">
          <h2 className="page-title">Review</h2>
          <div className="page-subtitle">Double-check the details before signing this transaction.</div>
        </div>
        {networkStatus?.api === "disconnected" && asset !== "btc" && (
          <div className="warning-banner">
            This {asset === "apl" ? "APL token" : "ARCH"} send uses Wallet Hub for signing orchestration. Check Wallet Hub API in Settings if signing fails.
          </div>
        )}
        {error && <ErrorBanner message={error} />}

        <div className="review-card">
          <div className="review-row">
            <div className="review-row-label">Asset</div>
            <div className="review-row-value">
              <span className="review-row-primary">
                <span style={{ display: "inline-flex", alignItems: "center", marginRight: 6 }}>
                  {renderAssetIcon(asset, asset === "apl" ? selectedToken : null, { inline: true })}
                </span>
                {reviewAssetLabel}
              </span>
            </div>
          </div>
          <div className="review-row">
            <div className="review-row-label">Network</div>
            <div className="review-row-value">
              <span className="review-row-primary">
                {asset === "btc" ? "Bitcoin" : "Arch"} {reviewIsTestnet ? (asset === "btc" ? "Testnet4" : "Testnet") : "Mainnet"}
              </span>
            </div>
          </div>
          {reviewAccount && (
            <div className="review-row">
              <div className="review-row-label">Signed by</div>
              <div className="review-row-value">
                <span className="review-row-primary">{reviewAccount.label}</span>
                <span className="review-row-sub"><SignerBadge account={reviewAccount} /></span>
              </div>
            </div>
          )}
          <div className="review-row">
            <div className="review-row-label">To</div>
            <div className="review-row-value">
              <span className="review-row-mono">
                {asset === "btc" ? btcPrepare?.toAddress ?? btcRecipient.address : reviewRecipient}
              </span>
              {asset !== "btc" && recipientResolution.result?.source === "arch-name" && (
                <span className="review-row-sub">{recipientResolution.result.name}</span>
              )}
            </div>
          </div>
          <div className="review-row">
            <div className="review-row-label">Amount</div>
            <div className="review-row-value">
              <span className="review-row-primary">{amountPrimary}</span>
              {amountSubline && <span className="review-row-sub">{amountSubline}</span>}
            </div>
          </div>
          {asset === "apl" && selectedToken && (
            <div className="review-row">
              <div className="review-row-label">Mint</div>
              <div className="review-row-value">
                <span className="review-row-mono">{selectedToken.mint}</span>
              </div>
            </div>
          )}
          {asset === "btc" && btcPrepare && (
            <div className="review-section">
              <div className="review-section-label">Network Fee</div>
              <div style={{ marginBottom: 10 }}>
                <BtcFeeTierPicker
                  tiers={feeTiers}
                  selectedId={feeTierId}
                  vsize={
                    btcPrepare.feeRate > 0
                      ? Math.max(1, Math.round(btcPrepare.feeSats / btcPrepare.feeRate))
                      : 0
                  }
                  btcUsd={btcUsd}
                  onSelect={handleSelectFeeTier}
                  disabled={preparing || loading}
                />
              </div>
              <div className="review-section-row">
                <span className="label">Fee</span>
                <span className="value">
                  {btcPrepare.feeSats.toLocaleString()} sats ({(btcPrepare.feeSats / 1e8).toFixed(8)} BTC)
                </span>
              </div>
              <div className="review-section-row">
                <span className="label">Fee rate</span>
                <span className="value">{btcPrepare.feeRate.toFixed(1)} sat/vB</span>
              </div>
              <div className="review-section-row">
                <span className="label">Inputs</span>
                <span className="value">{btcPrepare.inputCount}</span>
              </div>
              {btcPrepare.changeSats > 0 && (
                <div className="review-section-row">
                  <span className="label">Change</span>
                  <span className="value">{btcPrepare.changeSats.toLocaleString()} sats</span>
                </div>
              )}
            </div>
          )}
          {asset === "btc" && btcPrepare && (
            <div className="review-total-row">
              <span className="label">Total</span>
              <span className="value">
                {((amountSats + btcPrepare.feeSats) / 1e8).toFixed(8)} BTC
              </span>
            </div>
          )}
        </div>

        <button
          className="btn btn-primary btn-full"
          onClick={handleSubmit}
          disabled={
            loading ||
            (asset === "btc" &&
              !canSignPreparedBtc({ preparing, prepared: btcPrepare, selectedTierId: feeTierId }))
          }
        >
          {loading
            ? (signStatus || "Signing…")
            : asset === "btc" && preparing
              ? "Updating fee…"
            : activeAccount && signerInfo(activeAccount).external
              ? signerInfo(activeAccount).approveLabel
              : "Confirm & Sign"}
        </button>
      </div>
    );
  }

  // Step 4: Complete
  const sentOnTestnet = (txResult?.network ?? state.network) === "testnet4";
  const explorerUrl = asset === "btc"
    ? `${sentOnTestnet ? BTC_EXPLORER_TESTNET : BTC_EXPLORER_MAINNET}${txResult?.rawTxid}`
    : `${sentOnTestnet ? ARCH_EXPLORER_TESTNET : ARCH_EXPLORER_MAINNET}${txResult?.rawTxid}`;

  const archState = asset === "btc" ? null : archOutcome?.kind ?? null;
  const completeCopy =
    archState === "failed" && archOutcome?.kind === "failed"
      ? { badge: "✕", title: "Transaction failed", subtitle: archOutcome.message }
      : archState === "pending"
        ? {
            badge: "…",
            title: "Submitted — confirming",
            subtitle: archPollDone
              ? "Not confirmed yet. It may still go through — check the explorer or Activity before sending again."
              : "Waiting for the Arch network to confirm. Don't send it again.",
          }
        : {
            badge: "✓",
            title: "Transaction sent",
            subtitle: `Your transaction is now broadcasting on the ${asset === "btc" ? "Bitcoin" : "Arch"} network.`,
          };

  return (
    <div className="send-form-shell">
      <div className="send-success" role="status">
        <div
          className={`send-success-badge${archState === "pending" ? " send-success-badge--pending" : archState === "failed" ? " send-success-badge--failed" : ""}`}
          aria-hidden
        >
          {completeCopy.badge}
        </div>
        <h2 className="send-success-title">{completeCopy.title}</h2>
        <div className="send-success-subtitle">{completeCopy.subtitle}</div>
        {txResult?.txid && (
          <div className="send-success-txid">{txResult.txid}</div>
        )}
        {txResult?.rawTxid && (
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-secondary"
          >
            View on {asset === "btc" ? "Mempool" : "Explorer"} →
          </a>
        )}
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-secondary btn-full" onClick={resetFlow}>
          Send another
        </button>
        <button className="btn btn-primary btn-full" onClick={() => navigate("/dashboard")}>
          Done
        </button>
      </div>
    </div>
  );
}

function hexToBase64(hex: string): string {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function tokenInputStep(decimals: number): string {
  if (decimals <= 0) return "1";
  return `0.${"0".repeat(Math.max(decimals - 1, 0))}1`;
}

function parseRawTokenAmount(rawAmount: string): bigint {
  const normalized = rawAmount.trim();
  if (!/^\d+$/.test(normalized)) return 0n;
  return BigInt(normalized);
}
