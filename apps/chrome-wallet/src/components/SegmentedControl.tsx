interface SegmentedControlProps<T extends string> {
  /** Accessible name of the group. */
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | undefined;
  onSelect: (id: T) => void;
}

/** A pick-one toggle. Selection is not a CTA, so it never uses `.btn-primary`. */
export default function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onSelect,
}: SegmentedControlProps<T>) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={option.id === value ? "active" : undefined}
          aria-pressed={option.id === value}
          onClick={() => onSelect(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
