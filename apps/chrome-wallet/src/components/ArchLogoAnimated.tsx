import type { CSSProperties } from "react";
import ArchIcon from "./ArchIcon";

/**
 * The mark as arch.network's pixel hero draws it: lit column ranges per
 * row, apex first, on a 15 x 11 grid with the mark's own proportions.
 */
const PIXEL_ROWS: ReadonlyArray<ReadonlyArray<readonly [from: number, to: number]>> = [
  [[6, 8]],
  [[6, 8]],
  [[5, 9]],
  [[4, 10]],
  [[4, 6], [8, 10]],
  [[3, 5], [9, 11]],
  [[3, 5], [9, 11]],
  [[2, 4], [10, 12]],
  [[1, 3], [11, 13]],
  [[1, 3], [11, 13]],
  [[0, 2], [12, 14]],
];

const APEX_COLUMN = 7;

const PIXELS = PIXEL_ROWS.flatMap((ranges, y) =>
  ranges.flatMap(([from, to]) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ x: from + i, y })),
  ),
);

interface ArchLogoAnimatedProps {
  size?: number;
  /** Set the product name under the mark. Without it the mark carries the accessible name. */
  wordmark?: boolean;
}

/**
 * Hero mark: pixels light from the apex down both legs, then resolve
 * into the vector mark. Plays once on mount and rests on the plain
 * mark, which is also all that shows under reduced motion.
 */
export default function ArchLogoAnimated({ size = 56, wordmark = true }: ArchLogoAnimatedProps) {
  return (
    <div className="arch-logo-animated">
      <span className="arch-hero-mark">
        <svg
          className="arch-hero-pixels"
          width={size}
          height={(size * 393) / 544}
          viewBox="0 0 15 11"
          preserveAspectRatio="none"
          aria-hidden
        >
          {PIXELS.map(({ x, y }) => (
            <rect
              key={`${x}-${y}`}
              x={x + 0.07}
              y={y + 0.07}
              width={0.86}
              height={0.86}
              style={{ "--step": y + Math.abs(x - APEX_COLUMN) * 0.35 } as CSSProperties}
            />
          ))}
        </svg>
        <ArchIcon size={size} color="var(--color-brand)" label={wordmark ? undefined : "Arch"} />
      </span>
      {wordmark && <span className="onboarding-wordmark">Arch Prime</span>}
    </div>
  );
}
