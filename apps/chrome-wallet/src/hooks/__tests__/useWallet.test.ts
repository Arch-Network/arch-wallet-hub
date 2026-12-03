// @vitest-environment happy-dom
/**
 * Regression test for the infinite `/tokens` feedback loop:
 *
 * `useWallet` listens to `chrome.storage.session.onChanged` only so
 * cross-realm keystore lock/unlock (`arch_wallet_session_key`) refreshes
 * wallet state. Unrelated session keys — such as parked Send form
 * checkpoints (`arch_wallet_send_form_session_btc`) or Hub session
 * tokens (`arch-wallet:hub-session-tokens`) — must NOT trigger
 * `walletStore.getState()`, otherwise every form write refreshes wallet
 * state and can loop indefinitely.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { DEFAULT_STATE } from "../../state/types";
import { SESSION_KEY_KEY } from "../../crypto/keystore";

const getStateMock = vi.fn(async () => DEFAULT_STATE);

vi.mock("../../state/wallet-store", () => ({
  walletStore: {
    getState: (...args: unknown[]) => getStateMock(...(args as [])),
  },
}));

vi.mock("../../crypto/keystore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../crypto/keystore")>()),
  keystore: { getMigrationStatus: async () => ({ kind: "fresh" }) },
}));

vi.mock("../../utils/sdk", () => ({
  invalidateClientCache: vi.fn(),
}));

vi.mock("../../session/unlock-signing-session", () => ({
  openSigningSessionAfterUnlock: vi.fn(async () => {}),
}));

const { useWallet } = await import("../useWallet");

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;

type StorageChange = { oldValue?: unknown; newValue?: unknown };
type AreaListener = (changes: Record<string, StorageChange>) => void;

function installFakeChromeStorage() {
  const localListeners = new Set<AreaListener>();
  const sessionListeners = new Set<AreaListener>();

  (globalThis as any).chrome = {
    storage: {
      local: {
        onChanged: {
          addListener: (fn: AreaListener) => localListeners.add(fn),
          removeListener: (fn: AreaListener) => localListeners.delete(fn),
        },
      },
      session: {
        onChanged: {
          addListener: (fn: AreaListener) => sessionListeners.add(fn),
          removeListener: (fn: AreaListener) => sessionListeners.delete(fn),
        },
      },
    },
  };

  return {
    fireSessionChange(changes: Record<string, StorageChange>) {
      for (const listener of sessionListeners) {
        listener(changes);
      }
    },
    sessionListenerCount: () => sessionListeners.size,
  };
}

let root: Root | null = null;

describe("useWallet chrome.storage.session.onChanged filtering", () => {
  beforeEach(() => {
    getStateMock.mockClear();
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    vi.restoreAllMocks();
    delete (globalThis as any).chrome;
  });

  it("ignores unrelated session keys and refreshes only on arch_wallet_session_key", async () => {
    const storage = installFakeChromeStorage();

    function Probe() {
      useWallet();
      return null;
    }

    root = createRoot(document.createElement("div"));
    flushSync(() => root!.render(createElement(Probe)));

    // Initial mount refresh calls walletStore.getState() once.
    expect(getStateMock).toHaveBeenCalledTimes(1);
    getStateMock.mockClear();

    // Unrelated session keys must NOT trigger a refresh.
    storage.fireSessionChange({
      arch_wallet_send_form_session_btc: {
        newValue: { form: { kind: "btc-arch-apl", recipient: "tb1p...", amount: "0.001" } },
      },
    });
    storage.fireSessionChange({
      "arch-wallet:hub-session-tokens": {
        newValue: { token: "jwt" },
      },
    });
    expect(getStateMock).not.toHaveBeenCalled();

    // Keystore session key changes MUST trigger a refresh.
    expect(SESSION_KEY_KEY).toBe("arch_wallet_session_key");
    storage.fireSessionChange({
      [SESSION_KEY_KEY]: { oldValue: undefined, newValue: "base64-kek" },
    });
    expect(getStateMock).toHaveBeenCalledTimes(1);

    // Unmount detaches the session listener.
    root.unmount();
    root = null;
    expect(storage.sessionListenerCount()).toBe(0);
    getStateMock.mockClear();
    storage.fireSessionChange({
      [SESSION_KEY_KEY]: { oldValue: "base64-kek", newValue: undefined },
    });
    expect(getStateMock).not.toHaveBeenCalled();
  });
});
