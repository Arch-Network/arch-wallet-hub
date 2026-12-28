// @vitest-environment happy-dom
/**
 * After email OTP verification completes, ExportKey must wait until React
 * unmounts SessionBootstrapper and remounts the iframe container (`frameRef`)
 * before invoking the post-OTP reveal. Calling reveal synchronously inside
 * `onReady` races React's commit and fails with "Could not open the secure page."
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const h = vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    verifyFreshlyForExport: vi.fn(),
    ensureClient: vi.fn(),
    revealSeedPhrase: vi.fn(),
    revealAccountKey: vi.fn(),
    onOtpReady: null as (() => void) | null,
    stamperContainers: [] as Array<HTMLElement | null>,
  };
});

vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));

vi.mock("@turnkey/iframe-stamper", () => ({
  IframeStamper: class {
    constructor(opts: { iframeContainer: HTMLElement | null }) {
      h.stamperContainers.push(opts.iframeContainer);
    }
    clear() {}
  },
}));

vi.mock("../../../hooks/useWallet", () => ({
  useWallet: () => ({
    state: { network: "testnet4" },
    activeAccount: {
      id: "acct-email",
      kind: "turnkey",
      authMethod: "email",
      label: "Email Wallet",
      btcAddress: "tb1pexporttest",
      archAddress: "ArchExportTest",
      publicKeyHex: "0".repeat(64),
      organizationId: "org-1",
      turnkeyResourceId: "res-1",
      recoveryEmail: "user@example.com",
      createdAt: 0,
    },
  }),
}));

vi.mock("../../../session/SessionManager", () => ({
  sessionManager: {
    ensureClient: (...args: unknown[]) => h.ensureClient(...args),
  },
}));

vi.mock("../../../session/export-verification", () => ({
  verifyFreshlyForExport: (...args: unknown[]) => h.verifyFreshlyForExport(...args),
}));

vi.mock("../../../session/SessionBootstrapper", () => ({
  default: ({ onReady }: { onReady: () => void }) => {
    h.onOtpReady = onReady;
    return createElement("div", { "data-testid": "otp-bootstrapper" }, "OTP");
  },
}));

vi.mock("../../../crypto/turnkey-key-ops", () => ({
  TURNKEY_EXPORT_IFRAME_URL: "https://export.turnkey.com",
  revealSeedPhrase: (...args: unknown[]) => h.revealSeedPhrase(...args),
  revealAccountKey: (...args: unknown[]) => h.revealAccountKey(...args),
}));

const { EmailSessionNeededError } = await import("../../../session/ensure-signing-session");
const { default: ExportKey } = await import("../ExportKey");

let root: Root | null = null;
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe("ExportKey post-OTP reveal", () => {
  beforeEach(() => {
    h.verifyFreshlyForExport.mockReset();
    h.ensureClient.mockReset().mockResolvedValue({ live: true });
    h.revealSeedPhrase.mockReset().mockResolvedValue(undefined);
    h.revealAccountKey.mockReset().mockResolvedValue(undefined);
    h.onOtpReady = null;
    h.stamperContainers = [];
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
  });

  it("mounts the iframe container before running the post-OTP reveal", async () => {
    h.verifyFreshlyForExport.mockImplementation(async (account: any, opts?: { emailCodeJustVerified?: boolean }) => {
      if (!opts?.emailCodeJustVerified) {
        throw new EmailSessionNeededError(account);
      }
    });

    const el = document.createElement("div");
    document.body.appendChild(el);
    root = createRoot(el);
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/export?material=seed"] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/export", element: createElement(ExportKey) }),
        ),
      ),
    );
    await settle();

    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    checkbox.click();
    await settle();

    const showButton = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Show recovery phrase"),
    )!;
    showButton.click();
    await settle();

    expect(el.querySelector('[data-testid="otp-bootstrapper"]')).not.toBeNull();
    expect(h.onOtpReady).not.toBeNull();

    // Complete OTP verification: ExportKey must unmount SessionBootstrapper,
    // remount the iframe container, and then call revealSeedPhrase.
    h.onOtpReady!();
    await settle();

    expect(el.querySelector(".error-banner")).toBeNull();
    expect(h.verifyFreshlyForExport).toHaveBeenCalledTimes(2);
    expect(h.verifyFreshlyForExport).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "acct-email" }),
      { emailCodeJustVerified: true },
    );
    expect(h.stamperContainers).toHaveLength(1);
    expect(h.stamperContainers[0]).toBeInstanceOf(HTMLElement);
    expect(h.revealSeedPhrase).toHaveBeenCalledTimes(1);
  });
});
