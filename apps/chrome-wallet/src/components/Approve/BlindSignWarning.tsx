import type { NetworkId } from "../../state/types";

/** Shown for requests the wallet can't decode. Approve stays disabled until the box is ticked. */
export default function BlindSignWarning({
  network,
  acknowledged,
  onAcknowledge,
}: {
  network: NetworkId;
  acknowledged: boolean;
  onAcknowledge: (acknowledged: boolean) => void;
}) {
  const mainnet = network === "mainnet";
  return (
    <div className="card" role="group" aria-label="Blind signing warning" style={{ marginBottom: 10 }}>
      <div className="input-label">Your wallet is on</div>
      <div style={{ fontWeight: 600, color: mainnet ? "var(--color-negative-text)" : undefined }}>
        {mainnet ? "Mainnet (real funds)" : "Testnet"}
      </div>
      <div className="approve-risk approve-risk-danger">
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Blind signing: the wallet can&apos;t read this request</div>
        It could move your funds or give this site control of them. Only continue if you trust the site and know
        exactly what you are approving.
        {!mainnet && " The wallet can't tell which network this is for, so it may also be valid on Mainnet."}
      </div>
      <label
        style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer", fontSize: 13, marginTop: 10 }}
      >
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => onAcknowledge(e.target.checked)}
          style={{ marginTop: 3 }}
        />
        <span>I understand the wallet can&apos;t check what this does, and I accept the risk.</span>
      </label>
    </div>
  );
}
