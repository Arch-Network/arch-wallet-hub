/**
 * Token marks. ARCH and BTC are drawn by `AssetIcon`; every other token
 * goes through `TokenIcon`, which shows its image or, when there is none
 * (or it fails to load), a monogram of its ticker. The Arch mark is never
 * the fallback: it would vouch for a token the wallet knows nothing about.
 *
 * With `wrapperClassName` (e.g. `asset-icon`) CSS owns the size. Without
 * it the icon is a `size` px circle.
 *
 * A failure is remembered per URL, not per mounted component: rows are
 * reused as metadata resolves, and a later working URL must still show.
 */
import { useState } from "react";

import { TOKEN_MARKS } from "../utils/known-tokens";
import ArchIcon from "./ArchIcon";

type Props = {
  /** Image src (registry-supplied, indexer-supplied, or undefined). */
  image?: string | null;
  /** Token ticker: the monogram when there's no image. */
  symbol: string;
  /** Diameter in px when there is no `wrapperClassName`. */
  size?: number;
  wrapperClassName?: string;
  /** Marks the wrapped icon container as the active shared-element morph target. */
  vtTokenIconActive?: boolean;
};

/** The whole of a short ticker, the first two letters of a longer one. */
function monogramOf(symbol: string): string {
  const letters = Array.from(symbol.trim());
  return letters.slice(0, letters.length <= 3 ? 3 : 2).join("") || "?";
}

const isPrimeMark = (src: string) => src === TOKEN_MARKS.primeBtc || src === TOKEN_MARKS.primeUsd;

export function TokenIcon({ image, symbol, size = 28, wrapperClassName, vtTokenIconActive }: Props) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = image && image !== failedSrc ? image : null;
  const monogram = monogramOf(symbol);

  return (
    <span
      className={`token-icon${wrapperClassName ? ` ${wrapperClassName}` : ""}`}
      // The Prime marks carry a badge that overhangs the coin.
      data-badged={src && isPrimeMark(src) ? true : undefined}
      data-vt-token-icon={vtTokenIconActive ? "active" : undefined}
      style={wrapperClassName ? undefined : { width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      {src ? (
        <img src={src} alt="" onError={() => setFailedSrc(image ?? null)} />
      ) : (
        <span className="token-monogram" data-length={monogram.length}>{monogram}</span>
      )}
    </span>
  );
}

/** The two native assets. `className` sizes it: `asset-icon`, or `asset-icon is-sm` inline. */
export function AssetIcon({ asset, className = "asset-icon" }: { asset: "arch" | "btc"; className?: string }) {
  if (asset === "btc") {
    return (
      <span className={`token-icon ${className} btc`} aria-hidden="true">
        <img src={TOKEN_MARKS.btc} alt="" />
      </span>
    );
  }
  return (
    <span className={`token-icon ${className} arch`} aria-hidden="true">
      <ArchIcon size={18} />
    </span>
  );
}
