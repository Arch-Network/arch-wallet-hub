import ArchIcon from "./ArchIcon";

/** Decorative artwork; the adjacent empty-state copy supplies its meaning. */
export default function EmptyStateArt({ kind }: { kind: "activity" | "collectibles" }) {
  if (kind === "collectibles") {
    return (
      <div className="empty-state-art collectibles-art" aria-hidden="true">
        <span className="collectibles-art-card" />
        <span className="collectibles-art-card">
          <ArchIcon size={44} color="var(--color-brand)" />
        </span>
      </div>
    );
  }

  return (
    <div className="empty-state-art activity-art" aria-hidden="true">
      <svg
        className="activity-art-svg"
        width="128"
        height="128"
        viewBox="0 0 128 128"
        fill="none"
      >
        <circle
          cx="64"
          cy="64"
          r="54"
          stroke="var(--border-card)"
          strokeWidth="1"
          strokeDasharray="2 5"
          opacity="0.85"
        />
        <rect
          x="22"
          y="20"
          width="74"
          height="84"
          rx="14"
          transform="rotate(-7 59 62)"
          fill="var(--surface-subtle)"
          stroke="var(--border-card)"
          strokeWidth="1"
        />
        <rect
          x="30"
          y="22"
          width="74"
          height="84"
          rx="14"
          fill="var(--surface-card)"
          stroke="var(--border-card)"
          strokeWidth="1"
        />
        <path
          d="M44 43C53 35 72 35 81 43"
          stroke="var(--color-brand)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray="2.5 3.5"
          opacity="0.8"
        />
        <circle cx="44" cy="43" r="3" fill="var(--color-brand)" />
        <circle cx="81" cy="43" r="3" fill="var(--surface-card)" stroke="var(--color-brand)" strokeWidth="1.5" />

        <circle cx="44" cy="63" r="5" fill="var(--surface-subtle)" stroke="var(--border-card)" strokeWidth="1" />
        <rect x="54" y="59.5" width="34" height="3.5" rx="1.75" fill="var(--border-card)" />
        <rect x="54" y="66" width="20" height="3" rx="1.5" fill="var(--border-card)" opacity="0.65" />

        <circle cx="44" cy="83" r="5" fill="var(--surface-subtle)" stroke="var(--border-card)" strokeWidth="1" />
        <rect x="54" y="79.5" width="28" height="3.5" rx="1.75" fill="var(--border-card)" />
        <rect x="54" y="86" width="16" height="3" rx="1.5" fill="var(--border-card)" opacity="0.65" />
      </svg>
      <span className="activity-art-badge">
        <ArchIcon size={16} color="var(--color-brand)" />
      </span>
    </div>
  );
}
