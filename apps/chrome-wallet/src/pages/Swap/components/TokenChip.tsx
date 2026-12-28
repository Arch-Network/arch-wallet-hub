/**
 * Token chip used by both the sell and receive cards. Renders the
 * token icon + ticker as a button; if `onClick` is provided the chip
 * is interactive and looks tappable, otherwise it's a read-only
 * presentation chip.
 */
import type { ReactNode } from "react";

import { TokenIcon } from "../../../components/TokenIcon";

type TokenChipProps = {
  symbol: string;
  iconPath?: string;
  onClick?: () => void;
  ariaLabel?: string;
  trailing?: ReactNode;
};

export function TokenChip({ symbol, iconPath, onClick, ariaLabel, trailing }: TokenChipProps) {
  const inner = (
    <>
      <TokenIcon image={iconPath} symbol={symbol} size={24} />
      <span className="swap-token-symbol">{symbol}</span>
      {trailing}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className="swap-token-chip swap-token-chip-button"
        onClick={onClick}
        aria-label={ariaLabel ?? `Change token (currently ${symbol})`}
      >
        {inner}
      </button>
    );
  }
  return <span className="swap-token-chip">{inner}</span>;
}
