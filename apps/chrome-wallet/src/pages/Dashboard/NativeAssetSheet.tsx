import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { AssetIcon } from "../../components/TokenIcon";
import Sheet from "../../components/Sheet";

interface NativeAssetSheetProps {
  asset: "arch" | "btc";
  /** The amount with its unit, or what stands in for it. */
  balance: string;
  usd: string | null;
  canSign: boolean;
  /** Label/value rows (`.btc-breakdown-row`). */
  children: ReactNode;
  onClose: () => void;
}

/** ARCH or BTC up close: the whole balance, what it's made of, and Send / Receive for that asset. */
export default function NativeAssetSheet({ asset, balance, usd, canSign, children, onClose }: NativeAssetSheetProps) {
  const navigate = useNavigate();
  const name = asset === "arch" ? "Arch" : "Bitcoin";
  return (
    <Sheet label={name} onClose={onClose}>
      <div className="asset-sheet-head">
        <AssetIcon asset={asset} />
        <div className="asset-sheet-name">{name}</div>
        <div className="asset-sheet-balance">{balance}</div>
        {usd && <div className="asset-sheet-usd">{usd}</div>}
      </div>
      <div className="asset-sheet-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate(`/send?asset=${asset}`)}
          disabled={!canSign}
          title={canSign ? undefined : "Watch-only wallet"}
        >
          Send
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => navigate(`/receive?asset=${asset}`)}>
          Receive
        </button>
      </div>
      <div className="btc-breakdown">{children}</div>
    </Sheet>
  );
}
