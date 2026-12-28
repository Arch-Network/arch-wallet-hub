/**
 * Whether a site's request fits the site's daily spend caps.
 *
 * Service worker only. It judges the request as the worker stored it when
 * the site sent it, never a description of it from a page.
 *
 *   Request                               No cap set   Any cap set
 *   ARCH transfer                         counted      counted, refused over the ARCH cap
 *   PSBT with an exact spend              counted      counted, refused over the Bitcoin cap
 *   PSBT with an ambiguous spend          allowed      needs the wallet password
 *   Token transfer                        allowed      needs the wallet password
 *   Arch transaction that only sends ARCH counted      counted, refused over the ARCH cap
 *   Any other Arch transaction, or a hash allowed      needs the wallet password
 *   Message the wallet can't read (blind) allowed      needs the wallet password
 *   Readable message                      allowed      allowed, it spends nothing
 *
 * - The password is asked for once per request, and the worker checks it.
 *   An unvalued request needs it under either cap: a blind signature can
 *   move BTC or ARCH, and a BIP-322 PSBT can authorize an Arch transaction.
 * - An exact PSBT spend is what leaves the wallet, Bitcoin fee included. An
 *   inscription counts as the sats it sits on. The Arch network fee and
 *   token-account deposits of a transfer the wallet builds are not counted.
 * - A site's own ARCH transaction counts its network fee too. On Testnet it
 *   isn't counted: it could be one for Mainnet, which has its own total.
 * - A cap that can't be read, or recent spending that is unknown, refuses.
 * - PSBTs that can't be decoded or ask for another sighash type than
 *   DEFAULT or ALL are always refused, and so is any request whose site
 *   isn't connected to the active account.
 */
import type { PendingRequest } from "../messaging/types";
import { archMessageMismatch } from "../prime/arch-message";
import { archSpendLamports } from "../utils/arch-spend";
import { isBlindSignRequest } from "../utils/blind-signing";
import { resolveOriginSigningAccount } from "../utils/origin-account";
import { assertPsbtSighashTypesAllowed } from "../utils/psbt-checks";
import { deterministicPsbtSpendSats, parsePsbt, summarizePsbt } from "../utils/psbt-summary";
import type { SpendAsset, SpendRefusal, UnvaluedKind } from "../utils/spend-decision";
import { parseU64DecimalString } from "../utils/u64-amount";
import { resolveAccountAddresses } from "./account-addresses";
import { spendingCapsOf } from "./site-permissions";
import { type SpendEntry, type SpendLedger, isCounted, recentSpend } from "./spend-ledger";
import type { StoredState, WalletAccount } from "./types";

type Cost =
  | { kind: "nothing" }
  | { kind: "valued"; asset: SpendAsset; amount: bigint }
  | { kind: "unvalued"; what: UnvaluedKind }
  | { kind: "refused"; reason: string };

export type SpendCheck = { ok: true; spend: SpendEntry | null } | ({ ok: false } & SpendRefusal);

function psbtCost(payload: { psbt?: unknown } | undefined, account: WalletAccount, state: StoredState): Cost {
  try {
    const psbt = String(payload?.psbt ?? "");
    assertPsbtSighashTypesAllowed(parsePsbt(psbt));
    const summary = summarizePsbt(
      psbt,
      resolveAccountAddresses(account, state.network).all,
      state.network === "mainnet" ? "mainnet" : "testnet",
    );
    const sats = deterministicPsbtSpendSats(summary);
    return sats === null ? { kind: "unvalued", what: "psbt" } : { kind: "valued", asset: "btc", amount: BigInt(sats) };
  } catch (err) {
    return { kind: "refused", reason: err instanceof Error ? err.message : "This PSBT can't be decoded." };
  }
}

function archTxCost(
  payload: { messageHex?: unknown; messageHashHex?: unknown } | undefined,
  account: WalletAccount,
  state: StoredState,
): Cost {
  const messageHex = payload?.messageHex;
  if (messageHex === undefined || messageHex === null) return { kind: "unvalued", what: "blind" };
  const mismatch = archMessageMismatch(messageHex, String(payload?.messageHashHex));
  if (mismatch) return { kind: "refused", reason: mismatch };
  const amount =
    state.network === "mainnet" && account.archAddress ? archSpendLamports(String(messageHex), account.archAddress) : null;
  return amount === null ? { kind: "unvalued", what: "arch-tx" } : { kind: "valued", asset: "arch", amount };
}

function costOf(request: PendingRequest, account: WalletAccount, state: StoredState): Cost {
  const payload = request.payload as Record<string, unknown> | undefined;
  switch (request.type) {
    case "SEND_TRANSFER": {
      const amount = parseU64DecimalString(payload?.lamports);
      return amount === null
        ? { kind: "refused", reason: "The requested amount can't be read." }
        : { kind: "valued", asset: "arch", amount };
    }
    case "SIGN_PSBT":
      return psbtCost(payload, account, state);
    case "SEND_TOKEN_TRANSFER":
      return { kind: "unvalued", what: "token" };
    case "SIGN_ARCH_MESSAGE_HASH":
      return archTxCost(payload, account, state);
    case "SIGN_MESSAGE":
      return isBlindSignRequest(request) ? { kind: "unvalued", what: "blind" } : { kind: "nothing" };
    default:
      return { kind: "refused", reason: `Unsupported request type: ${request.type}` };
  }
}

export const isCap = (cap: unknown): cap is number => Number.isSafeInteger(cap) && (cap as number) >= 0;

/** `passwordConfirmed`: the wallet password was entered for this request, and was right. */
export function checkSpend(
  state: StoredState,
  ledger: SpendLedger,
  request: PendingRequest,
  opts: { now: number; passwordConfirmed: boolean },
): SpendCheck {
  const signer = resolveOriginSigningAccount(state, request.origin);
  if (!signer.ok) return { ok: false, code: "REQUEST_REFUSED", reason: signer.reason };

  const cost = costOf(request, signer.account, state);
  if (cost.kind === "refused") return { ok: false, code: "REQUEST_REFUSED", reason: cost.reason };
  if (cost.kind === "nothing") return { ok: true, spend: null };

  const caps = spendingCapsOf(state.connectedSites[request.origin]);
  if (cost.kind === "unvalued") {
    if (!caps || opts.passwordConfirmed) return { ok: true, spend: null };
    return { ok: false, code: "PASSWORD_REQUIRED", kind: cost.what };
  }

  const { asset, amount } = cost;
  const spend: SpendEntry = {
    origin: request.origin,
    asset,
    network: state.network,
    amount: amount.toString(),
    ts: opts.now,
    requestId: request.id,
  };
  const cap = asset === "arch" ? caps?.spendingLimitSatsPerDay : caps?.btcSpendingLimitSatsPerDay;
  if (cap !== undefined) {
    if (!isCap(cap)) return { ok: false, code: "INVALID_CAP" };
    const recent = recentSpend(ledger, spend, opts.now);
    if (recent === null) return { ok: false, code: "RECENT_SPEND_UNKNOWN" };
    if (recent + (isCounted(ledger, spend) ? 0n : amount) > BigInt(cap)) {
      return {
        ok: false,
        code: "CAP_EXCEEDED",
        asset,
        capAmount: String(cap),
        recentAmount: recent.toString(),
        requestedAmount: spend.amount,
      };
    }
  }
  return { ok: true, spend };
}
