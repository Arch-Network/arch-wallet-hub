import { describePsbtInputRune, type PsbtInputAssets } from "../../utils/psbt-assets";

/** Inscriptions and runes on the inputs being signed, and the box that accepts spending them. */
export function PsbtAssetsNotice({
  assets,
  acknowledged,
  onAcknowledge,
}: {
  assets: PsbtInputAssets;
  acknowledged: boolean;
  onAcknowledge: (acknowledged: boolean) => void;
}) {
  return (
    <div
      className="approve-risk approve-risk-warn"
      style={{ marginTop: 8 }}
      role="group"
      aria-label="Inscriptions and runes in this transaction"
    >
      <div>This transaction spends Bitcoin outputs that hold:</div>
      <ul style={{ margin: "6px 0 8px", paddingLeft: 18, overflowWrap: "anywhere" }}>
        {assets.inscriptions.map((id, i) => (
          <li key={`i${i}`}>Inscription {id}</li>
        ))}
        {assets.runes.map((rune, i) => (
          <li key={`r${i}`}>Rune {describePsbtInputRune(rune)}</li>
        ))}
      </ul>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => onAcknowledge(e.target.checked)}
          style={{ marginTop: 3, flexShrink: 0 }}
        />
        <span>I understand these assets may leave my wallet or be lost.</span>
      </label>
    </div>
  );
}
