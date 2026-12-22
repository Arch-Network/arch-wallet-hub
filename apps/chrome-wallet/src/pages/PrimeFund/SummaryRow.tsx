/** One more line of the review, in the style of the network fee line. */
export default function SummaryRow({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="transfer-row">
      <div className="transfer-row-head">
        <span className="input-label">{label}</span>
        <span className="transfer-row-amount">{value}</span>
      </div>
      {note && <div className="transfer-note">{note}</div>}
    </div>
  );
}
