import type { ReactNode } from "react";

interface SegmentedControlProps<T extends string> {
  /** Accessible name of the group. */
  label: string;
  options: ReadonlyArray<{ id: T; label: ReactNode }>;
  value: T | undefined;
  onSelect: (id: T) => void;
  className?: string;
}

/** A pick-one toggle. Selection is not a CTA, so it never uses `.btn-primary`. */
export default function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onSelect,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div className={className ? `segmented ${className}` : "segmented"} role="group" aria-label={label}>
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
