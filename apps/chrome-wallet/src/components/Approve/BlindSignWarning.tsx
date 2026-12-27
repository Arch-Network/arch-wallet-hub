import type { NetworkId } from "../../state/types";

/** Why the user has to accept a risk before signing. */
export type SigningRisk =
  /** Nothing about the request could be read. */
  | "blind"
  /** An Arch transaction with steps the wallet can't read. */
  | "partial"
  /** Fully read, and it gives someone else funds they aren't plainly being sent, or control of them. */
  | "control"
  /** Fully read, but it may be a Mainnet transaction shown to a Testnet wallet. */
  | "network";

const COPY: Record<SigningRisk, { title: string; body: string; accept: string }> = {
  blind: {
    title: "Blind signing: the wallet can't read this request",
    body: "It could move your funds or give this site control of them. Only continue if you trust the site and know exactly what you are approving.",
    accept: "I understand the wallet can't check what this does, and I accept the risk.",
  },
  partial: {
    title: "The wallet can't read all of this transaction",
    body: "The steps it can't read could move your funds, on top of what is shown below. Only continue if you trust the site.",
    accept: "I understand the wallet can't check every step, and I accept the risk.",
  },
  control: {
    title: "This gives away your funds, or control of them",
    body: "Someone else gets them now, or could move them later without asking you. Scams often ask for this. Only continue if you meant to do it.",
    accept: "I understand this gives someone else my funds or control of them, and I accept the risk.",
  },
  network: {
    title: "This may be a Mainnet transaction",
    body: "Your wallet is on Testnet, but the wallet couldn't confirm that this transaction is. If it is for Mainnet, it moves real funds.",
    accept: "I understand this may move real funds, and I accept the risk.",
  },
};

/** Approve stays disabled until the box is ticked. */
export default function BlindSignWarning({
  risk,
  network,
  networkConfirmed,
  acknowledged,
  onAcknowledge,
}: {
  risk: SigningRisk;
  network: NetworkId;
  /** The request is known to be for `network` and no other. */
  networkConfirmed: boolean;
  acknowledged: boolean;
  onAcknowledge: (acknowledged: boolean) => void;
}) {
  const mainnet = network === "mainnet";
  const { title, body, accept } = COPY[risk];
  return (
    <div
      className="card"
      role="group"
      aria-label={risk === "blind" || risk === "partial" ? "Blind signing warning" : "Signing warning"}
      style={{ marginBottom: 10 }}
    >
      <div className="input-label">Your wallet is on</div>
      <div style={{ fontWeight: 600, color: mainnet ? "var(--color-negative-text)" : undefined }}>
        {mainnet ? "Mainnet (real funds)" : "Testnet"}
      </div>
      <div className="approve-risk approve-risk-danger">
        <div style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>
        {body}
        {risk !== "network" && !mainnet && !networkConfirmed && " The wallet can't tell which network this is for, so it may also be valid on Mainnet."}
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
        <span>{accept}</span>
      </label>
    </div>
  );
}
