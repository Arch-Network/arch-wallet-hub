import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useState } from "react";
import CopyButton from "../../components/CopyButton";
import ErrorBanner from "../../components/ErrorBanner";
import SegmentedControl from "../../components/SegmentedControl";
import { funding } from "../../prime/funding-client";
import { fundingErrorText } from "../../prime/funding-copy";
import {
  type AusdDepositItem,
  type AusdDestination,
  type AusdRoute,
  FundingError,
} from "../../prime/funding-types";
import { isExternalAccount, type WalletAccount } from "../../state/types";
import { formatBaseUnits } from "../../utils/amount-display";
import { reopenForExternalSigning } from "../../utils/runtime-context";
import { signerInfo } from "../../wallets/capabilities";
import BridgeNotice from "./BridgeNotice";
import SolanaUsdcOptions from "./SolanaUsdcOptions";
import { useBridgeStatus } from "./useBridgeStatus";
import { useSigningSession } from "./useSigningSession";

const POLL_INTERVAL_MS = 20_000;

const NETWORK_NAMES: Record<string, string> = {
  "eip155:1": "Ethereum",
  "eip155:8453": "Base",
  "eip155:42161": "Arbitrum",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "Solana",
};

const DESTINATIONS: Record<AusdDestination, string> = { wallet: "Main", perps: "Perps", lend: "Lend" };

const PHASES: Record<AusdDepositItem["phase"], string> = {
  observed: "Seen",
  source_confirmed: "Confirming",
  source_finalized: "Confirmed",
  minted: "Received",
};

/** What the bridge has seen arrive, while the worker is signed in. */
function useDeposits(routeId: number | undefined): AusdDepositItem[] {
  const [items, setItems] = useState<AusdDepositItem[]>([]);
  useEffect(() => {
    if (routeId === undefined) return;
    let current = true;
    const poll = () =>
      funding.ausdDeposits(routeId).then(
        (next) => current && setItems(next),
        // The next deposit address request signs in again.
        (err) => err instanceof FundingError && err.code === "signin_required" && clearInterval(timer),
      );
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    void poll();
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [routeId]);
  return items;
}

export default function AusdDeposit({ account }: { account: WalletAccount }) {
  const { status, error: statusError, reload } = useBridgeStatus(funding.ausdStatus);
  const { gate, withSession } = useSigningSession(account);
  const [routeId, setRouteId] = useState<string>();
  const [destination, setDestination] = useState<AusdDestination>("wallet");
  const [shown, setShown] = useState<{ route: AusdRoute; destination: AusdDestination; address: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deposits = useDeposits(shown?.route.routeId);

  const routes = status?.routes ?? [];
  const route = routes.find((r) => String(r.routeId) === routeId) ?? routes[0];

  const showAddress = useCallback(async () => {
    if (!route) return;
    setBusy(true);
    setError(null);
    try {
      if ((isExternalAccount(account) || account.authMethod === "passkey" || account.authMethod === "wallet") && (await reopenForExternalSigning("/prime/fund?asset=ausd"))) return;
      const address = await withSession(() => funding.ausdDepositAddress(route.routeId, destination));
      setShown({ route, destination, address });
    } catch (err) {
      setError(fundingErrorText(err));
    } finally {
      setBusy(false);
    }
  }, [account, route, destination, withSession]);

  if (gate) return <>{gate}</>;

  if (shown) {
    return <AusdAddress {...shown} deposits={deposits} onBack={() => setShown(null)} />;
  }

  const blocked = status?.depositsPaused ? "deposits_paused" : null;
  const signer = signerInfo(account);
  return (
    <div className="prime-fund-step">
      <BridgeNotice error={statusError} onRetry={reload} blocked={blocked} />
      {!status && !statusError && <div className="prime-muted-empty">Checking the bridge…</div>}
      {status && !route && <div className="prime-muted-empty">No supported USDC networks right now.</div>}
      {route && (
        <>
          <div className="form-field">
            <span className="form-field-label">Send USDC from</span>
            <SegmentedControl
              label="Network"
              options={routes.map((r) => ({ id: String(r.routeId), label: networkName(r) }))}
              value={String(route.routeId)}
              onSelect={setRouteId}
            />
          </div>
          <div className="form-field">
            <span className="form-field-label">Deliver aUSD to</span>
            <SegmentedControl
              label="Account"
              options={route.destinations.map((d) => ({ id: d, label: DESTINATIONS[d] }))}
              value={destination}
              onSelect={setDestination}
            />
          </div>
          <p className="prime-fund-note">
            You sign a sign-in message for the aUSD bridge. It moves no funds. The wallet then shows an address on{" "}
            {networkName(route)} to send USDC to.
          </p>
          {error && <ErrorBanner message={error} />}
          <button
            type="button"
            className="btn btn-primary btn-full"
            onClick={() => void showAddress()}
            disabled={!!blocked || busy || !route.destinations.includes(destination)}
          >
            {busy ? "Signing in…" : signer.external ? signer.approveLabel : "Sign in and show address"}
          </button>
          {status && !statusError && !blocked && !busy && !error && route.destinations.includes(destination) && (
            <SolanaUsdcOptions route={route} enabled={import.meta.env.WXT_BITPONT_FUNDING === "true"} />
          )}
        </>
      )}
    </div>
  );
}

interface AusdAddressProps {
  route: AusdRoute;
  destination: AusdDestination;
  address: string;
  deposits: AusdDepositItem[];
  onBack: () => void;
}

function AusdAddress({ route, destination, address, deposits, onBack }: AusdAddressProps) {
  const network = networkName(route);
  const units = (amount: string) => formatBaseUnits(BigInt(amount), route.decimals);
  return (
    <div className="prime-fund-step" data-testid="prime-fund-ausd-address">
      <div className="card prime-fund-address">
        <div className="receive-qr-frame">
          <QRCodeSVG value={address} size={148} bgColor="#ffffff" fgColor="#0d0f17" level="M" marginSize={2} />
        </div>
        <code className="prime-fund-address-text mono">{address}</code>
        <CopyButton text={address} className="receive-copy-full" label="Copy address" />
        <p className="prime-fund-note">
          Only send <strong>USDC</strong> on <strong>{network}</strong>, at least{" "}
          <strong>{units(route.minimumDeposit)} USDC</strong>. Anything else may be lost. It arrives as aUSD in your{" "}
          {DESTINATIONS[destination]} account.
        </p>
      </div>
      {deposits.length > 0 && (
        <div>
          <div className="prime-section-head">
            <span className="prime-section-title">Deposits from {network}</span>
          </div>
          <div className="prime-bridge-card">
            {deposits.map((item) => (
              <div className="prime-bridge-row" key={item.creditId}>
                <div>
                  <div className="prime-bridge-main">{units(item.amount)} aUSD</div>
                  <div className="prime-bridge-sub">To {DESTINATIONS[item.destination]}</div>
                </div>
                <span className={`prime-status-pill ${item.phase === "minted" ? "settled" : "pending"}`}>
                  {item.needsAttention ? "Needs review" : PHASES[item.phase]}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      <button type="button" className="btn btn-secondary btn-full" onClick={onBack}>
        Change network or account
      </button>
    </div>
  );
}

const networkName = (route: AusdRoute) => NETWORK_NAMES[route.sourceNetwork] ?? route.sourceNetwork;
