import { AssetIcon } from "../../components/TokenIcon";

interface AmountFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** What the account holds, already formatted. */
  available?: string | null;
  onMax?: () => void;
  hint: string;
  disabled?: boolean;
}

export default function AmountField({ value, onChange, available, onMax, hint, disabled }: AmountFieldProps) {
  return (
    <div className="form-field">
      <label className="form-field-label" htmlFor="prime-fund-amount">
        Amount
      </label>
      <div className="amount-field">
        <div className="amount-field-row">
          <input
            id="prime-fund-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            aria-describedby="prime-fund-amount-hint"
          />
          <span className="amount-field-unit">
            <AssetIcon asset="btc" className="asset-icon is-sm" />
            BTC
          </span>
        </div>
        {(available || onMax) && (
          <div className="amount-field-row amount-field-foot">
            <span className="send-available">{available && `Available ${available}`}</span>
            {onMax && (
              <button type="button" className="amount-chip" onClick={onMax} disabled={disabled}>
                Max
              </button>
            )}
          </div>
        )}
      </div>
      <div id="prime-fund-amount-hint" className="form-field-hint">
        {hint}
      </div>
    </div>
  );
}
