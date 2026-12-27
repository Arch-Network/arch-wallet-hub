import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import BackBar from "../../components/BackBar";
import { AssetIcon, TokenIcon } from "../../components/TokenIcon";
import SegmentedControl from "../../components/SegmentedControl";
import { useNavigationHeld } from "../../hooks/useNavigationHold";
import { useWallet } from "../../hooks/useWallet";
import { TOKEN_MARKS } from "../../utils/known-tokens";
import { isWatchAccount, type WalletAccount } from "../../state/types";
import "../Prime/Prime.css";
import AusdDeposit from "./AusdDeposit";
import BtcDeposit from "./BtcDeposit";
import BtcWithdraw from "./BtcWithdraw";
import DeepLinkCard from "./DeepLinkCard";
import "./PrimeFund.css";
import Transfers from "./Transfers";

export interface FormProps {
  account: WalletAccount;
  /** Fields carried over when the page reopened in a window of its own. */
  initial: { amount: string; to: string };
  onReviewing: (reviewing: boolean) => void;
}

const TABS = [
  { id: "deposit", label: "Deposit" },
  { id: "withdraw", label: "Withdraw" },
  { id: "transfer", label: "Transfer" },
] as const;

const ASSETS = [
  { id: "btc", label: <><AssetIcon asset="btc" className="asset-icon is-sm" />BTC</> },
  { id: "ausd", label: <><TokenIcon image={TOKEN_MARKS.usd} symbol="aUSD" size={18} />aUSD</> },
] as const;

type Tab = (typeof TABS)[number]["id"];
type Asset = (typeof ASSETS)[number]["id"];

export default function PrimeFund() {
  const navigate = useNavigate();
  const { state, activeAccount, loading } = useWallet();
  const held = useNavigationHeld();

  return (
    <div className="prime-page prime-fund-page">
      <BackBar title="Fund Arch Prime" onBack={() => navigate("/prime")} disabled={held} />
      {loading || !activeAccount ? null : state.network !== "mainnet" ? (
        <Notice testId="prime-fund-testnet" badge="Mainnet Only" title="Prime funding is on Mainnet">
          You're viewing Testnet4. Switch to Mainnet in Settings to deposit to Arch Prime or withdraw from
          it.
        </Notice>
      ) : isWatchAccount(activeAccount) ? (
        <Notice testId="prime-fund-watch-only" badge="Watch-only" title="This wallet can't sign">
          Switch to a wallet that holds its key to move funds in or out of Arch Prime.
        </Notice>
      ) : (
        // A new account starts from an empty form.
        <FundTabs key={activeAccount.id} account={activeAccount} />
      )}
    </div>
  );
}

function FundTabs({ account }: { account: WalletAccount }) {
  const [params] = useSearchParams();
  const [initial] = useState({ amount: params.get("amount") ?? "", to: params.get("to") ?? "" });
  const [tab, setTab] = useState<Tab>(TABS.find((t) => t.id === params.get("tab"))?.id ?? "deposit");
  const [asset, setAsset] = useState<Asset>(ASSETS.find((a) => a.id === params.get("asset"))?.id ?? "btc");
  const [reviewing, setReviewing] = useState(false);
  const form: FormProps = { account, initial, onReviewing: setReviewing };

  return (
    <>
      {!reviewing && <SegmentedControl label="Action" options={TABS} value={tab} onSelect={setTab} />}
      {!reviewing && tab !== "transfer" && (
        <div className="prime-fund-asset">
          <span className="form-field-label">Asset</span>
          <SegmentedControl label="Asset" options={ASSETS} value={asset} onSelect={setAsset} />
        </div>
      )}
      {tab === "deposit" && asset === "btc" && <BtcDeposit {...form} />}
      {tab === "deposit" && asset === "ausd" && <AusdDeposit account={account} />}
      {tab === "withdraw" && asset === "btc" && <BtcWithdraw {...form} />}
      {tab === "withdraw" && asset === "ausd" && (
        <DeepLinkCard title="Withdraw aUSD to USDC">
          <p className="prime-fund-note">
            The wallet can't check this withdrawal before signing yet, so it's made in the Arch Prime app. Use the same
            account there.
          </p>
        </DeepLinkCard>
      )}
      {tab === "transfer" && (
        <Transfers
          onDepositToPerps={() => {
            setTab("deposit");
            setAsset("ausd");
          }}
        />
      )}
    </>
  );
}

function Notice({ testId, badge, title, children }: { testId: string; badge: string; title: string; children: string }) {
  return (
    <div className="prime-testnet-card" data-testid={testId}>
      <span className="prime-testnet-badge">{badge}</span>
      <div className="prime-empty-title">{title}</div>
      <div className="prime-empty-copy">{children}</div>
    </div>
  );
}
