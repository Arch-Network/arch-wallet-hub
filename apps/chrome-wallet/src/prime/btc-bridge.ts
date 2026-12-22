/** Client for the BTC bridge (`/api/deposit`) and its accounts on Arch. Service worker only. */
import bs58 from "bs58";
import { bytesToHex } from "../utils/hex";
import type { ArchMessage } from "./arch-message";
import { bridgeFetch, bridgeJson, type BridgeReply, errorCodes, replyError, requireSats, requireThat } from "./bridge-http";
import { type BtcBridgeStatus, type BtcWithdrawalStatus, FundingError, type FundingErrorCode } from "./funding-types";
import {
  abtcAddress,
  BRIDGE_PROGRAM,
  bridgeConfigAddress,
  depositVaultAddress,
  escrowAddress,
  isAbtcMint,
  verifyWithdrawalBuild,
  type WithdrawalRequest,
} from "./withdrawal-message";

const ARCH_RPC_URL = "https://rpc.mainnet.arch.network";
const RPC_TIMEOUT_MS = 10_000;
const ACCOUNT_NOT_FOUND = 404;

/** The bridge reports its own unfinished payouts as a hold; they don't stop new ones. */
const NON_BLOCKING_HOLD = "customer_work_incomplete";

async function rpc(method: string, key: Uint8Array): Promise<any> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: Array.from(key) });
  const reply = await fetch(ARCH_RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    credentials: "omit",
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  })
    .then((res) => res.json())
    .catch(() => null);
  if (reply?.error?.code === ACCOUNT_NOT_FOUND) return null;
  if (reply?.result === undefined || reply.error) throw new FundingError("unavailable");
  return reply.result;
}

/** An account's owner and data, or null if it doesn't exist. */
async function readAccount(key: Uint8Array): Promise<{ owner: string; bytes: Uint8Array; view: DataView } | null> {
  const account = await rpc("read_account_info", key);
  if (account === null) return null;
  const bytes = Uint8Array.from(requireThat(Array.isArray(account.data), account.data));
  return { owner: String(account.owner), bytes, view: new DataView(bytes.buffer) };
}

/** An account of the bridge program, told apart by its 8-character discriminator. */
async function readBridgeAccount(key: Uint8Array, kind: string): Promise<DataView | null> {
  const account = await readAccount(key);
  if (!account) return null;
  const { owner, bytes, view } = account;
  return requireThat(owner === String(BRIDGE_PROGRAM) && new TextDecoder().decode(bytes.subarray(0, 8)) === kind, view);
}

async function readConfig() {
  const data = await readBridgeAccount(bridgeConfigAddress(), "BRIDGECF");
  if (!data || data.byteLength < 707) throw new FundingError("unverified_response");
  const u64 = (offset: number) => requireSats(data.getBigUint64(offset, true));
  return {
    depositFeeSats: u64(651),
    maxMinerFeeSats: u64(659),
    minDepositSats: u64(667),
    maxDepositSats: u64(675),
    minWithdrawalSats: u64(683),
    maxWithdrawalSats: u64(691),
    depositsPaused: data.getUint8(703) !== 0,
    withdrawalsPaused: data.getUint8(704) !== 0,
  };
}

async function readAbtcBalance(user: Uint8Array): Promise<number | null> {
  try {
    const account = await readAccount(abtcAddress(user));
    return account ? requireSats(account.view.getBigUint64(64, true)) : 0;
  } catch {
    return null;
  }
}

/** Fails closed: a flag the bridge leaves out counts as paused or held. */
async function readReadiness() {
  // Not ready is a 503 that still says why.
  const reply: BridgeReply = await bridgeFetch("/deposit/readyz").catch(() => ({ status: 0, body: null }));
  const body = reply.body;
  if (!body?.current) throw replyError(reply.status === 451 ? reply : { status: 503, body: null });
  requireThat(isAbtcMint(body.current.mint), null);
  const holds = Array.isArray(body.holds) ? body.holds : [];
  const blockingHolds = holds.filter((hold: unknown) => hold !== NON_BLOCKING_HOLD);
  return {
    held: blockingHolds.length > 0 || !(body.ready === true || holds.length > 0),
    depositsPaused: body.current.paused?.deposits !== false,
    withdrawalsPaused: body.current.paused?.withdrawals !== false,
    lowLiquidity: body.current.low_liquidity === true,
    payoutFeeSats: /^\d{1,9}$/.test(body.automatic_customer_payout_fee_sats)
      ? Number(body.automatic_customer_payout_fee_sats)
      : null,
  };
}

export async function readBtcBridgeStatus(user: Uint8Array): Promise<BtcBridgeStatus> {
  const [ready, config, abtcSats] = await Promise.all([readReadiness(), readConfig(), readAbtcBalance(user)]);
  const block = (paused: boolean, code: FundingErrorCode) => (paused ? code : ready.held ? "service_hold" : null);
  const { depositsPaused, withdrawalsPaused, ...limits } = config;
  return {
    ...limits,
    depositBlock: block(ready.depositsPaused || depositsPaused, "deposits_paused"),
    withdrawalBlock: block(ready.withdrawalsPaused || withdrawalsPaused, "withdrawals_paused"),
    lowLiquidity: ready.lowLiquidity,
    payoutFeeSats: ready.payoutFeeSats,
    abtcSats,
  };
}

/**
 * Register this wallet's deposit address with the bridge and return it.
 * The address the bridge names must be the one Arch derives for the user's
 * own vault: anything else would be someone else's money box.
 */
export async function registerDeposit(user: Uint8Array): Promise<string> {
  const beneficiary = bs58.encode(user);
  const [watch, vaultAddress] = await Promise.all([
    bridgeJson("/deposit/v1/watches", { body: { user: beneficiary } }),
    rpc("get_account_address", depositVaultAddress(user)),
  ]);
  if (watch.execution_held !== false) throw new FundingError("service_hold");
  return requireThat(
    watch.registered === true &&
      watch.beneficiary === beneficiary &&
      (watch.route?.destination ?? "wallet") === "wallet" &&
      typeof watch.address === "string" &&
      watch.address.startsWith("bc1") &&
      watch.address === vaultAddress,
    watch.address,
  );
}

const withdrawalBody = ({ user, nonce, amountSats, script }: WithdrawalRequest) => ({
  user: bs58.encode(user),
  nonce: String(nonce),
  amount_sats: String(amountSats),
  destination_script_hex: bytesToHex(script),
});

/** The unsigned withdrawal, checked field by field. */
export async function buildWithdrawal(
  request: Omit<WithdrawalRequest, "nonce">,
): Promise<{ request: WithdrawalRequest; message: ArchMessage }> {
  const escrow = await readBridgeAccount(escrowAddress(request.user), "ESCROW00");
  // An account that has never withdrawn has no escrow yet and starts at 0.
  const numbered = { ...request, nonce: escrow ? escrow.getBigUint64(74, true) : 0n };
  const build = await bridgeJson("/deposit/v1/withdrawals/build", { body: withdrawalBody(numbered) });
  return { request: numbered, message: verifyWithdrawalBuild(build, numbered) };
}

const NOT_SENT = [
  "withdrawal_not_accepted_busy",
  "withdrawal_not_accepted_stale",
  "durable_nonce_account_invalid",
  "durable_nonce_fee_payer_unfunded",
];

/** Send the signed withdrawal. Unless the bridge says it was refused, it may have gone out. */
export async function admitWithdrawal(request: WithdrawalRequest, message: ArchMessage, signature: Uint8Array): Promise<void> {
  const unknown = new FundingError("outcome_unknown", { nonce: String(request.nonce) });
  const signed = { version: 0, signatures: [Array.from(signature)], message };
  const reply = await bridgeFetch("/deposit/v1/withdrawals/admit", {
    body: { ...withdrawalBody(request), signed },
    timeoutMs: 60_000,
  }).catch(() => {
    throw unknown;
  });
  if (reply.status >= 200 && reply.status < 300) return;
  const refused =
    reply.status === 409
      ? errorCodes(reply).some((code) => NOT_SENT.includes(code))
      : reply.status >= 400 && reply.status < 500;
  throw refused ? replyError(reply) : unknown;
}

export async function trackWithdrawal(user: Uint8Array, nonce: string): Promise<BtcWithdrawalStatus> {
  requireThat(/^\d{1,20}$/.test(nonce), null);
  const id = bs58.encode(user);
  // Asks the bridge to look at the withdrawal now. History answers either way.
  await bridgeFetch("/deposit/v1/withdrawals/track", { body: { user: id, nonce } }).catch(() => null);
  const history = await bridgeJson(`/deposit/v1/history/${id}?limit=50`);
  const item = requireThat(Array.isArray(history.items), history.items).find(
    (row: any) => row?.kind === "withdrawal" && String(row.nonce) === nonce,
  );
  const state = item?.observation?.state;
  const txid = item?.observation?.payout_txid;
  return {
    state: typeof state === "string" && /^\w{1,40}$/.test(state) ? state : null,
    payoutTxid: typeof txid === "string" && /^[0-9a-f]{64}$/.test(txid) ? txid : null,
  };
}
