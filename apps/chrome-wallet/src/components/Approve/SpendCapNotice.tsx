import { type SpendDecision, spendRefusalMessage } from "../../utils/spend-decision";

interface Props {
  decision: SpendDecision | null;
  password: string;
  onPasswordChange: (password: string) => void;
}

/** Why the site's daily spend cap blocks this request, or the password it needs to go ahead. */
export default function SpendCapNotice({ decision, password, onPasswordChange }: Props) {
  if (!decision || decision.ok) return null;
  const needsPassword = decision.code === "PASSWORD_REQUIRED";
  return (
    <div className="approve-spend-cap">
      <div
        role="alert"
        className={`approve-risk ${needsPassword ? "approve-risk-warn" : "approve-risk-danger"}`}
      >
        {spendRefusalMessage(decision)}
      </div>
      {needsPassword && (
        <div style={{ marginTop: 8 }}>
          <label className="input-label" htmlFor="spend-cap-password">
            Wallet password
          </label>
          <input
            id="spend-cap-password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            style={{ width: "100%", boxSizing: "border-box" }}
          />
        </div>
      )}
    </div>
  );
}
