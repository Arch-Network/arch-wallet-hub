// @vitest-environment happy-dom
/** Unlocking opens a passkey session, except in the toolbar popup or to connect a site. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { DEFAULT_STATE } from "../../state/types";

const h = vi.hoisted(() => ({ toolbar: false, openSession: vi.fn(async () => {}) }));
vi.mock("../../state/wallet-store", () => ({
  walletStore: { getState: async () => DEFAULT_STATE, unlock: async () => {} },
}));
vi.mock("../../crypto/keystore-public", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../crypto/keystore-public")>()),
  keystoreStatus: { getMigrationStatus: async () => ({ kind: "fresh" }) },
}));
vi.mock("../../utils/sdk", () => ({ invalidateClientCache: () => {} }));
vi.mock("../../utils/runtime-context", () => ({ isInToolbarPopup: () => h.toolbar }));
vi.mock("../../session/unlock-signing-session", () => ({ openSigningSessionAfterUnlock: h.openSession }));
vi.mock("../../messaging/approval-surface", () => ({
  isConnectApproval: async (hash: string) => hash === "#/approve/connect",
}));

const { useWallet } = await import("../useWallet");
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
const listeners = { addListener: () => {}, removeListener: () => {} };
let root: Root;

beforeEach(() => {
  h.openSession.mockClear();
  (globalThis as any).chrome = { storage: { local: { onChanged: listeners }, session: { onChanged: listeners } } };
});
afterEach(() => {
  root.unmount();
  window.location.hash = "";
  delete (globalThis as any).chrome;
});

it.each([
  ["the wallet in a tab", "#/dashboard", false, 1],
  ["a signing request's window", "#/approve/sign", false, 1],
  ["a connect request's window", "#/approve/connect", false, 0],
  ["the toolbar popup", "#/dashboard", true, 0],
])("unlocking in %s opens a session the right number of times", async (_name, hash, toolbar, times) => {
  h.toolbar = toolbar;
  window.location.hash = hash;
  let api: ReturnType<typeof useWallet> | null = null;
  function Probe() {
    api = useWallet();
    return null;
  }
  root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(Probe)));
  await api!.unlock("password");
  expect(h.openSession).toHaveBeenCalledTimes(times);
});
