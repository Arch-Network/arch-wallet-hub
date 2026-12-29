import { formatAmountText, formatTimestamp, formatBtcUsd, timestampToMs } from "../utils/format";
import {
  type TxStatus,
  statusBadgeClass,
  statusLabel,
} from "../utils/tx-status";
import { AssetIcon } from "./TokenIcon";

export type ActivityRowType = "arch" | "apl" | "btc";
export type ActivityRowDirection = "in" | "out" | "neutral" | "unknown" | "self";

export interface ActivityRowTx {
  txid: string;
  type: ActivityRowType;
  direction: ActivityRowDirection;
  /** Short label, e.g. "Sent BTC", "Swap", "Received Token". */
  label: string;
  /** Pre-signed amount string, e.g. "+0.001 BTC" or "-1024 APL". */
  amountLabel?: string;
  /** Raw timestamp (ms string, ISO, or seconds) — formatted via formatTimestamp. */
  timestamp?: string;
  status: TxStatus;
  /** URL opened on row click (typically an explorer link). */
  explorerUrl: string;
  /** BTC sats — used to compute the USD subtitle. */
  sats?: number;
}

export interface ActivityRowProps {
  tx: ActivityRowTx;
  btcUsd?: number | null;
  /** The row sits under a date heading, so it only needs the time. */
  timeOnly?: boolean;
  showChain?: boolean;
}

/** Direction class for the chip and the amount. */
function dirClassFor(direction: ActivityRowDirection): string {
  if (direction === "in") return "inbound";
  if (direction === "out") return "outbound";
  return "neutral";
}

/** An arrow when the direction is known; else the chain the transaction is on. */
function DirectionGlyph({ tx }: { tx: ActivityRowTx }) {
  if (tx.direction === "in") return <ArrowDown />;
  if (tx.direction === "out") return <ArrowUp />;
  return <AssetIcon asset={tx.type === "btc" ? "btc" : "arch"} className="tx-chain" />;
}

function ArrowDown() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14" />
      <path d="M19 12l-7 7-7-7" />
    </svg>
  );
}

function ArrowUp() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  );
}

/** "+0.16000000 BTC" → "+0.16 BTC". Anything but "<amount> <unit>" stays as it is. */
function readableAmount(label: string): string {
  const match = /^([+-]?[\d,]+(?:\.\d+)?)( .+)?$/.exec(label);
  return match ? `${formatAmountText(match[1]!, 9)}${match[2] ?? ""}` : label;
}

function whenLabel(tx: ActivityRowTx, timeOnly: boolean): string {
  const ms = timestampToMs(tx.timestamp);
  if (ms !== null) {
    return timeOnly
      ? new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : formatTimestamp(tx.timestamp!);
  }
  return tx.status === "pending" || tx.status === "unconfirmed" ? "Waiting for confirmation" : "Time unavailable";
}

/**
 * "Success" rows go uncluttered — we only surface a badge when the tx
 * is pending, failed, or in some other not-yet-final state.
 */
function shouldShowStatusBadge(status: TxStatus): boolean {
  return status !== "success" && status !== "confirmed";
}

/**
 * A transaction, linking to its page on the explorer. One layout on every
 * screen: what happened and when on the left, how much on the right.
 * Only money coming in is coloured; a send is not an error.
 */
export function ActivityRow({ tx, btcUsd, timeOnly = false, showChain = false }: ActivityRowProps) {
  const usd = tx.type === "btc" && tx.sats ? formatBtcUsd(tx.sats, btcUsd ?? null) : null;
  const direction = dirClassFor(tx.direction);
  return (
    <a
      href={tx.explorerUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="tx-row tx-row-link"
      title="View on the explorer"
    >
      <span className={`tx-dir ${direction}`}>
        <DirectionGlyph tx={tx} />
        {showChain && (tx.direction === "in" || tx.direction === "out") && (
          <span className="tx-network" role="img" aria-label={tx.type === "btc" ? "Bitcoin" : "Arch"}>
            <AssetIcon asset={tx.type === "btc" ? "btc" : "arch"} className="tx-network-icon" />
          </span>
        )}
      </span>
      <span className="tx-info">
        <span className="tx-title">
          <span className="tx-label">{tx.label}</span>
          <svg className="tx-external" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3H3v10h10v-3M9 2h5v5M14 2 7 9" />
          </svg>
        </span>
        <span className="tx-time">{whenLabel(tx, timeOnly)}</span>
      </span>
      <span className="tx-amount-cell">
        {tx.amountLabel && (
          <span className={`tx-amount ${direction}`} title={tx.amountLabel}>{readableAmount(tx.amountLabel)}</span>
        )}
        {shouldShowStatusBadge(tx.status) && (
          <span className={`badge ${statusBadgeClass(tx.status)}`}>{statusLabel(tx.status)}</span>
        )}
        {usd && <span className="tx-usd">{usd}</span>}
      </span>
    </a>
  );
}

export default ActivityRow;
