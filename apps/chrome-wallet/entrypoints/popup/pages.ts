/**
 * The screens behind the popup and side panel routes, each loaded the
 * first time it is shown, so opening the wallet doesn't parse every
 * screen and its SDKs. Unlock stays a static import in App: it is the
 * first screen of a locked wallet and is small.
 */
import { lazy } from "react";

export const Onboarding = lazy(() => import("../../src/pages/Onboarding/Onboarding"));
export const AddWatch = lazy(() => import("../../src/pages/AddWatch/AddWatch"));
export const Dashboard = lazy(() => import("../../src/pages/Dashboard/Dashboard"));
export const Send = lazy(() => import("../../src/pages/Send/Send"));
export const SendRune = lazy(() => import("../../src/pages/SendRune/SendRune"));
export const SendInscription = lazy(() => import("../../src/pages/SendInscription/SendInscription"));
export const Receive = lazy(() => import("../../src/pages/Receive/Receive"));
export const History = lazy(() => import("../../src/pages/History/History"));
export const Collectibles = lazy(() => import("../../src/pages/Collectibles/Collectibles"));
export const TokenList = lazy(() => import("../../src/pages/TokenList/TokenList"));
export const TokenDetail = lazy(() => import("../../src/pages/TokenDetail/TokenDetail"));
export const RuneDetail = lazy(() => import("../../src/pages/RuneDetail/RuneDetail"));
export const Approve = lazy(() => import("../../src/pages/Approve/Approve"));
export const Settings = lazy(() => import("../../src/pages/Settings/Settings"));
export const ExportKey = lazy(() => import("../../src/pages/ExportKey/ExportKey"));
export const ImportWallet = lazy(() => import("../../src/pages/ImportWallet/ImportWallet"));
export const Recover = lazy(() => import("../../src/pages/Recover/Recover"));
export const Swap = lazy(() => import("../../src/pages/Swap/Swap"));
export const Prime = lazy(() => import("../../src/pages/Prime/Prime"));
export const PrimeFund = lazy(() => import("../../src/pages/PrimeFund/PrimeFund"));
