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
      <div className="form-field-header">
        <label className="form-field-label" htmlFor="prime-fund-amount">
          Amount
        </label>
        {available && <span className="form-field-meta">Available {available}</span>}
      </div>
      <div className="form-field-input form-field-input--amount">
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
        <span className="form-field-suffix">BTC</span>
        {onMax && (
          <button type="button" className="form-field-action" onClick={onMax} disabled={disabled}>
            MAX
          </button>
        )}
      </div>
      <div id="prime-fund-amount-hint" className="form-field-hint">
        {hint}
      </div>
    </div>
  );
}
