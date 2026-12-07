// @vitest-environment happy-dom
/**
 * An empty /init candidate list is not a missing code and not a rate
 * limit. Recover via email uses the same lookup, so the unlock screen
 * must not send the user there, and it must not ask /init again until
 * they choose Retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    initRecoveryEmail: vi.fn(async () => ({
      challengeId: "chal-1",
      candidates: [] as Array<{ candidateToken: string; resourceId?: string }>,
      emailMasked: "a***@example.com",
      expiresAt: "2026-12-01T00:00:00.000Z",
    })),
  };
});

vi.mock("@arch-network/wallet-hub-sdk", () => ({
  WalletHubClient: class {
    initRecoveryEmail = h.initRecoveryEmail;
    startRecoveryEmailOtp = vi.fn();
  },
}));

vi.mock("../../state/wallet-store", () => ({
  walletStore: {
    getState: async () => ({ hubApiKey: "test-key", hubBaseUrl: "https://hub.test" }),
  },
}));

vi.mock("../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
}));

const { default: SessionBootstrapper, EMPTY_RECOVERY_CANDIDATES_MESSAGE } = await import(
  "../SessionBootstrapper"
);

const account = {
  id: "acct-1",
  label: "Email wallet",
  btcAddress: "tb1p-addr",
  publicKeyHex: "02",
  kind: "turnkey" as const,
  turnkeyResourceId: "res-1",
  organizationId: "org-1",
  authMethod: "email" as const,
  recoveryEmail: "ada.wallet@example.com",
  createdAt: 0,
};

let root: Root | null = null;
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) break;
    await settle(10);
  }
}

function button(el: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find((b) => b.textContent === label);
}

async function renderUnlock() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  root.render(
    createElement(
      MemoryRouter,
      null,
      createElement(SessionBootstrapper, {
        account,
        onReady() {},
        onCancel() {},
      }),
    ),
  );
  await waitFor(() => !!el.textContent && !el.textContent.includes("Sending code..."));
  return el;
}

describe("email unlock when /init has no candidates", () => {
  beforeEach(() => {
    h.initRecoveryEmail.mockClear();
    h.initRecoveryEmail.mockResolvedValue({
      challengeId: "chal-1",
      candidates: [],
      emailMasked: "a***@example.com",
      expiresAt: "2026-12-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
  });

  it("says the wallet is not on file, hides Recover via email, and does not retry on its own", async () => {
    const el = await renderUnlock();

    expect(el.textContent).toContain(EMPTY_RECOVERY_CANDIDATES_MESSAGE);
    expect(el.textContent).not.toMatch(/active code/i);
    expect(el.textContent).not.toMatch(/rate limit/i);
    expect(el.textContent).not.toMatch(/wait a bit/i);
    expect(el.textContent).not.toMatch(/Recover via email/);
    expect(button(el, "Recover via email")).toBeUndefined();

    const retry = [...el.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Retry"));
    expect(retry).toBeDefined();
    expect(retry!.disabled).toBe(true);
    expect(retry!.textContent).toMatch(/Retry in \d+s/);
    retry!.click();
    await settle(200);

    expect(h.initRecoveryEmail).toHaveBeenCalledTimes(1);
  });
});
