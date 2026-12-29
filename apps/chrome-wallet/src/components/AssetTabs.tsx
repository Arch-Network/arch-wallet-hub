import type { ReactNode } from "react";

interface AssetTabsProps<T extends string> {
  label: string;
  panelId: string;
  options: ReadonlyArray<{ id: T; label: ReactNode }>;
  value: T;
  onSelect: (value: T) => void;
  segmented?: boolean;
}

/** Home and Receive use a single panel whose contents follow the focused tab. */
export default function AssetTabs<T extends string>({
  label, panelId, options, value, onSelect, segmented,
}: AssetTabsProps<T>) {
  return (
    <div className={segmented ? "receive-segmented" : "text-tabs"} role="tablist" aria-label={label}>
      {options.map((option, index) => {
        const selected = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            id={`${panelId}-${option.id}`}
            className={segmented ? `receive-segment${selected ? " active" : ""}` : undefined}
            role="tab"
            aria-controls={panelId}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(option.id)}
            onKeyDown={(event) => {
              let next: number;
              switch (event.key) {
                case "ArrowLeft": next = (index + options.length - 1) % options.length; break;
                case "ArrowRight": next = (index + 1) % options.length; break;
                case "Home": next = 0; break;
                case "End": next = options.length - 1; break;
                default: return;
              }
              event.preventDefault();
              const { id } = options[next];
              onSelect(id);
              document.getElementById(`${panelId}-${id}`)?.focus();
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
