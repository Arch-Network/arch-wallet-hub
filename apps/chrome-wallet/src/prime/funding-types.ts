/**
 * Messages between the /prime/fund page and the service worker. The page
 * gets previews, addresses and statuses. Signatures, session tokens and
 * unsigned transactions stay in the worker.
 */

export const PRIME_FUND_MESSAGE = "PRIME_FUND";

export type FundingErrorCode =
  | "locked"
  | "mainnet_only"
  | "watch_only"
  | "no_mainnet_address"
  | "invalid_amount"
  | "invalid_destination"
  | "region_restricted"
  | "deposits_paused"
  | "withdrawals_paused"
  | "service_hold"
  | "unavailable"
  | "rejected"
  | "unverified_response"
  | "amount_outside_limits"
  | "insufficient_balance"
  | "insufficient_btc"
  | "protected_btc"
  | "preview_expired"
  | "in_progress"
  | "session_needed"
  | "signing_failed"
  | "signin_required"
  /** Something may have been sent. Never offer a plain retry for this one. */
  | "outcome_unknown";

/** Amounts in `details` are base units as decimal strings. */
export interface FundingFailure {
  code: FundingErrorCode;
  details?: Record<string, string>;
}

export interface BtcBridgeStatus {
  /** Null when deposits are open. */
  depositBlock: FundingErrorCode | null;
  withdrawalBlock: FundingErrorCode | null;
  lowLiquidity: boolean;
  depositFeeSats: number;
  minDepositSats: number;
  maxDepositSats: number;
  minWithdrawalSats: number;
  maxWithdrawalSats: number;
  maxMinerFeeSats: number;
  /** The payout fee the service expects to charge, or null if it doesn't say. */
  payoutFeeSats: number | null;
  /** aBTC in the wallet's main account, or null if it couldn't be read. */
  abtcSats: number | null;
}

interface PreviewBase {
  /** Names this preview to `confirm`. Good for one confirmation. */
  id: string;
  expiresAt: number;
  amountSats: number;
}

export interface BtcDepositPreview extends PreviewBase {
  kind: "btc-deposit";
  fromAddress: string;
  /** The bridge vault address that belongs to this wallet. */
  depositAddress: string;
  networkFeeSats: number;
  feeRate: number;
  bridgeFeeSats: number;
  receiveSats: number;
}

export interface BtcWithdrawalPreview extends PreviewBase {
  kind: "btc-withdrawal";
  fromArchAddress: string;
  destination: string;
  payoutFeeSats: number | null;
  maxMinerFeeSats: number;
}

export type FundingPreview = BtcDepositPreview | BtcWithdrawalPreview;

export type FundingReceipt =
  | { kind: "btc-deposit"; txid: string }
  | { kind: "btc-withdrawal"; nonce: string };

/** A confirmed transfer that may have been sent, kept until the user says they've checked. */
export interface UnresolvedTransfer {
  preview: FundingPreview;
  details: Record<string, string>;
}

export interface BtcWithdrawalStatus {
  /** The bridge's own word for it, or null before it lists the withdrawal. */
  state: string | null;
  payoutTxid: string | null;
}

export type AusdDestination = "wallet" | "perps" | "lend";

export interface AusdRoute {
  routeId: number;
  /** CAIP-2, e.g. `eip155:1`. */
  sourceNetwork: string;
  minimumDeposit: string;
  minimumWithdrawal: string;
  withdrawalFee: string;
  decimals: number;
  destinations: AusdDestination[];
}

export interface AusdBridgeStatus {
  depositsPaused: boolean;
  withdrawalsPaused: boolean;
  routes: AusdRoute[];
}

export interface AusdDepositItem {
  creditId: string;
  phase: "observed" | "source_confirmed" | "source_finalized" | "minted";
  amount: string;
  destination: AusdDestination;
  needsAttention: boolean;
}

/** What the page can ask of the worker. Every call acts on the active account. */
export interface FundingApi {
  btcStatus(): Promise<BtcBridgeStatus>;
  previewBtcDeposit(amountSats: number): Promise<BtcDepositPreview>;
  previewBtcWithdrawal(amountSats: number, destination: string): Promise<BtcWithdrawalPreview>;
  /** Signs and sends what `previewId` described, once. */
  confirm(previewId: string): Promise<FundingReceipt>;
  /** While there is one, no other transfer of its kind is previewed or sent. */
  unresolved(kind: FundingPreview["kind"]): Promise<UnresolvedTransfer | null>;
  acknowledge(kind: FundingPreview["kind"]): Promise<void>;
  trackBtcWithdrawal(nonce: string): Promise<BtcWithdrawalStatus>;
  ausdStatus(): Promise<AusdBridgeStatus>;
  /** Signs in to the bridge if needed, then asks for this wallet's deposit address. */
  ausdDepositAddress(routeId: number, destination: AusdDestination): Promise<string>;
  /** Needs a sign-in from `ausdDepositAddress`; throws `signin_required` otherwise. */
  ausdDeposits(routeId: number): Promise<AusdDepositItem[]>;
}

export type FundingMethod = keyof FundingApi;

export type FundingResponse = { ok: true; value: unknown } | { ok: false; error: FundingFailure };

export class FundingError extends Error {
  constructor(
    readonly code: FundingErrorCode,
    readonly details?: Record<string, string>,
  ) {
    super(code);
    this.name = "FundingError";
  }
}
