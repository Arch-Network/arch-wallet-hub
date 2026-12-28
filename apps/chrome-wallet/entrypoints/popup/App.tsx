import { Suspense, useEffect, useRef } from "react";
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useWallet } from "../../src/hooks/useWallet";
import { walletStore } from "../../src/state/wallet-store";
import {
  applyDiagnosticsRuntime,
  installGlobalErrorHandlers,
} from "../../src/utils/log";
import Header from "../../src/components/Header";
import ConnectionBanner from "../../src/components/ConnectionBanner";
import PendingApprovalBar from "../../src/components/PendingApprovalBar";
import PasskeyWaitBanner from "../../src/components/PasskeyWaitBanner";
import NavBar from "../../src/components/NavBar";
import { isTabRoute } from "../../src/components/nav-items";
import RouteSettle from "../../src/components/RouteSettle";
import SideNav from "../../src/components/SideNav";
import { useApiStatus } from "../../src/hooks/useApiStatus";
import Unlock from "../../src/pages/Unlock/Unlock";
import {
  AddWatch,
  Approve,
  Collectibles,
  Dashboard,
  ExportKey,
  History,
  ImportWallet,
  Onboarding,
  Prime,
  PrimeFund,
  Receive,
  Recover,
  RuneDetail,
  Send,
  SendInscription,
  SendRune,
  Settings,
  Swap,
  TokenDetail,
  TokenList,
} from "./pages";
import { hasActiveRecoveryCheckpoint } from "../../src/state/recovery-session";
import { watchUserActivity, type ActivityThrottle } from "../../src/utils/user-activity";

const ROUTE_STORAGE_KEY = "arch_wallet_last_route";
const VALID_ROUTES = [
  "/dashboard",
  "/prime",
  "/prime/fund",
  "/send",
  "/receive",
  "/history",
  "/collectibles",
  "/tokens",
  "/swap",
  "/settings",
];

function RouteRestorer() {
  const location = useLocation();
  const navigate = useNavigate();
  const initial = useRef(location);

  useEffect(() => {
    // A delayed storage read must never override an explicit route or a click.
    if (initial.current.key !== location.key || location.search) return;
    if (location.pathname !== "/" && location.pathname !== "/dashboard") return;
    let cancelled = false;
    async function restore() {
      if (await hasActiveRecoveryCheckpoint()) return "/recover";
      if (location.pathname === "/dashboard") return;
      const saved = (await chrome.storage.local.get(ROUTE_STORAGE_KEY))[ROUTE_STORAGE_KEY];
      return VALID_ROUTES.includes(saved) ? saved : "/dashboard";
    }
    void restore().catch(() => "/dashboard").then((path) => {
      // The browser can update the hash before React processes the route.
      const current = window.location.hash.slice(1) || "/";
      if (path && !cancelled && current === location.pathname) {
        navigate(path, { replace: true });
      }
    });
    return () => { cancelled = true; };
  }, [location, navigate]);

  useEffect(() => {
    if (VALID_ROUTES.includes(location.pathname)) {
      chrome.storage.local.set({ [ROUTE_STORAGE_KEY]: location.pathname });
    }
  }, [location.pathname]);

  return null;
}

/**
 * Notifies the background of UI activity so it can reset the
 * auto-lock timer: right away on every navigation, and (throttled) on
 * pointer, key and scroll input, so typing in Send or Swap without
 * changing screens doesn't lock the wallet mid-flow. Popup and side
 * panel both render this App.
 */
function ActivityPinger() {
  const location = useLocation();
  const throttleRef = useRef<ActivityThrottle | null>(null);
  useEffect(() => {
    const { throttle, stop } = watchUserActivity(window);
    throttleRef.current = throttle;
    return () => {
      throttleRef.current = null;
      stop();
    };
  }, []);
  // Declared after the effect above, so the throttle exists by now.
  useEffect(() => {
    throttleRef.current?.flush();
  }, [location.pathname]);
  return null;
}

/** Per-route layout class -- caps form/settings widths in wide side panel. */
function bodyClassForPath(pathname: string): string {
  if (pathname === "/send") return "app-body app-body-medium";
  if (pathname === "/receive") return "app-body app-body-narrow";
  if (pathname.startsWith("/tokens/")) return "app-body app-body-wide";
  if (pathname === "/collectibles") return "app-body app-body-wide";
  if (pathname === "/prime") return "app-body app-body-wide";
  if (pathname === "/swap" || pathname === "/prime/fund") return "app-body app-body-medium";
  if (
    pathname.startsWith("/settings") ||
    pathname === "/add-wallet" ||
    pathname === "/add-watch" ||
    pathname === "/export" ||
    pathname === "/import" ||
    pathname === "/tokens"
  ) {
    return "app-body app-body-medium";
  }
  if (pathname === "/dashboard" || pathname === "/") return "app-body app-body-full";
  return "app-body";
}

const spinner = (
  <div className="spinner-center">
    <div className="spinner" />
  </div>
);

function AppRoutes() {
  const { state, migration, activeAccount, loading, lock, unlock, refresh, setNetwork, sealLegacy } = useWallet();

  // Diagnostics sync: mirror the persisted toggles into the runtime
  // log module whenever they change. Effect captures the wallet
  // state from the same hook the rest of the shell uses, so we
  // don't double-poll storage.
  useEffect(() => {
    applyDiagnosticsRuntime({
      debugMode: !!state.debugMode,
      sentryOptIn: !!state.sentryOptIn,
    });
  }, [state.debugMode, state.sentryOptIn]);

  // Defer probing until the wallet is unlocked. Probing earlier reads the
  // locked-shell state (empty indexerApiKey), which causes the auth-gated
  // BTC fee-estimates endpoint to 401 and pin a spurious
  // "Bitcoin data unavailable" banner until the next 30s tick / Retry.
  const apiStatusEnabled = state.initialized && !state.locked;
  const { status: networkStatus, retry: retryApi } = useApiStatus({ enabled: apiStatusEnabled });
  const location = useLocation();
  const bodyRef = useRef<HTMLDivElement>(null);

  const isApproveRoute = location.pathname.startsWith("/approve/");
  const isRecoverRoute = location.pathname.startsWith("/recover");
  const showHubWarning =
    location.pathname.startsWith("/settings") ||
    location.pathname === "/add-wallet";

  const bodyClass = bodyClassForPath(location.pathname);

  if (loading) return spinner;

  // Recovery flow is always reachable, even when locked or fresh.
  if (isRecoverRoute) {
    return (
      <div className="app-container">
        <div className="app-body">
          <Routes>
            <Route path="/recover" element={<Recover onRecovered={refresh} />} />
            <Route path="*" element={<Navigate to="/recover" replace />} />
          </Routes>
        </div>
      </div>
    );
  }

  // Legacy plaintext blob exists -- nudge the user to set a password
  // before we let them do anything else. This is a one-shot screen.
  if (migration.kind === "needs_password") {
    return <Onboarding onComplete={refresh} secureLegacyState={migration.legacyState} />;
  }

  if (!state.initialized) {
    return <Onboarding onComplete={refresh} />;
  }

  if (state.locked) {
    return <Unlock onUnlock={unlock} />;
  }

  // Defensive: if the keystore is initialized + unlocked but the
  // accounts array is empty (e.g. a forget-last-wallet path failed
  // to flip `initialized` to false), routing the user to the main
  // dashboard would render a broken shell. Bounce them to
  // Onboarding so they always have a path forward.
  if (state.accounts.length === 0) {
    return <Onboarding onComplete={refresh} />;
  }

  // Important UX boundary: password unlock opens the wallet. Email
  // OTP is only a signing-session bootstrap for email-auth wallets,
  // not a general app unlock requirement. The previous app-wide
  // SessionBootstrapper gate made read-only wallet access depend on
  // email delivery + Turnkey OTP_AUTH, which stranded users on
  // "Verify by email" even when they only wanted dashboard/history.
  // Signing-sensitive flows should request/open a session at the
  // point of signing instead of blocking the whole shell here.

  if (isApproveRoute) {
    return (
      <div className="app-container approve-shell" data-network={state.network}>
        <div className="app-body" style={{ paddingTop: 8 }}>
          <ActivityPinger />
          <Routes>
            <Route path="/approve/:requestId" element={<Approve />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </div>
      </div>
    );
  }

  return (
    <div className="app-container" data-network={state.network} data-flow={!isTabRoute(location.pathname)}>
      <SideNav network={state.network} />
      <div className="app-main">
        <Header
          account={activeAccount}
          accounts={state.accounts}
          network={state.network}
          networkStatus={networkStatus}
          onLock={lock}
          onNetworkChange={setNetwork}
          onSelectAccount={async (id) => {
            await walletStore.setActiveAccount(id);
            await refresh();
          }}
        />
        <PendingApprovalBar />
        <ConnectionBanner status={networkStatus} onRetry={retryApi} showHubWarning={showHubWarning} />
        <div className={bodyClass} ref={bodyRef}>
          <RouteRestorer />
          <ActivityPinger />
          <Suspense fallback={spinner}>
            <RouteSettle target={bodyRef} />
            <Routes>
              <Route path="/" element={null} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/prime" element={<Prime />} />
              <Route path="/prime/fund" element={<PrimeFund />} />
              <Route path="/send" element={<Send networkStatus={networkStatus} />} />
              <Route path="/rune/:runeId" element={<RuneDetail />} />
              <Route path="/send-rune/:runeId" element={<SendRune />} />
              <Route path="/send-inscription/:inscriptionId" element={<SendInscription />} />
              <Route path="/receive" element={<Receive />} />
              <Route path="/history" element={<History />} />
              <Route path="/collectibles" element={<Collectibles />} />
              <Route path="/tokens" element={<TokenList />} />
              <Route path="/tokens/:mint" element={<TokenDetail />} />
              <Route path="/swap" element={<Swap />} />
              <Route path="/approve/:requestId" element={<Approve />} />
              <Route path="/settings/:section?" element={<Settings />} />
              <Route path="/export" element={<ExportKey />} />
              <Route path="/import" element={<ImportWallet />} />
              <Route path="/add-wallet" element={<Onboarding onComplete={refresh} addMode />} />
              <Route path="/add-watch" element={<AddWatch />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Routes>
          </Suspense>
        </div>
        <NavBar />
      </div>
    </div>
  );
}

export default function App() {
  // Install global error/unhandled-rejection listeners once per popup
  // realm so uncaught throws reach `log.error` (and Sentry, when opted
  // in). Done in `App` rather than `AppRoutes` so the listeners don't
  // re-install across route transitions.
  useEffect(() => {
    const teardown = installGlobalErrorHandlers(window);
    return teardown;
  }, []);

  return (
    <HashRouter>
      {/* For the full-screen states (onboarding, recovery, approve); the main shell has its own. */}
      <Suspense fallback={spinner}>
        <AppRoutes />
      </Suspense>
      <PasskeyWaitBanner />
    </HashRouter>
  );
}
