import ArchIcon from "./ArchIcon";

/** Decorative artwork; the adjacent empty-state copy supplies its meaning. */
export default function EmptyStateArt({ kind }: { kind: "activity" | "collectibles" }) {
  if (kind === "collectibles") {
    return (
      <div className="empty-state-art collectibles-art" aria-hidden>
        <span className="collectibles-art-card" />
        <span className="collectibles-art-card">
          <ArchIcon size={44} color="var(--color-brand)" />
        </span>
      </div>
    );
  }
  return (
    <img
      className="empty-state-art"
      src={`/illustrations/${kind}.webp`}
      alt=""
      width={128}
      height={128}
      decoding="async"
    />
  );
}
