// @vitest-environment happy-dom
/**
 * Changing the auto-lock setting takes effect at once: the background
 * reschedules its alarm from the saved setting when it hears
 * USER_ACTIVE, so that message has to go out after the save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";

const h = vi.hoisted(() => ({ events: [] as string[] }));

vi.mock("../../state/wallet-store", () => ({
  walletStore: {
    getState: async () => ({ accounts: [] }),
    setAutoLockMinutes: async (minutes: number) => {
      await new Promise((r) => setTimeout(r, 5));
      h.events.push(`saved ${minutes}`);
    },
  },
}));
vi.mock("../../crypto/keystore-public", () => ({
  UNLOCKED_MARKER_KEY: "arch_wallet_unlocked",
  keystoreStatus: { getMigrationStatus: async () => ({ kind: "fresh" }) },
}));
vi.mock("../../utils/sdk", () => ({ invalidateClientCache: () => {} }));
vi.mock("../../session/unlock-signing-session", () => ({
  openSigningSessionAfterUnlock: async () => {},
}));

const { useWallet } = await import("../useWallet");

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;

const listeners = { addListener: () => {}, removeListener: () => {} };
let root: Root | null = null;

beforeEach(() => {
  h.events = [];
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async (message: { type: string }) => {
        h.events.push(`message ${message.type}`);
      },
    },
    storage: { local: { onChanged: listeners }, session: { onChanged: listeners } },
  };
});

afterEach(() => {
  root?.unmount();
  root = null;
  delete (globalThis as any).chrome;
});

describe("useWallet().setAutoLockMinutes", () => {
  it("restarts the background's auto-lock countdown after saving the new setting", async () => {
    let api: ReturnType<typeof useWallet> | null = null;
    function Probe() {
      api = useWallet();
      return null;
    }
    root = createRoot(document.createElement("div"));
    flushSync(() => root!.render(createElement(Probe)));

    await api!.setAutoLockMinutes(5);

    expect(h.events).toEqual(["saved 5", "message USER_ACTIVE"]);
  });
});
