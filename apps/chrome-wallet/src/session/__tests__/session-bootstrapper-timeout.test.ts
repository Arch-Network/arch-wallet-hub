// @vitest-environment happy-dom
/**
 * The Hub SDK's deadline fires before the unlock screen's own, so a
 * verify that times out arrives as the SDK's error. The code may be
 * spent by then: the screen must start a new challenge, not send the
 * user back to type the same code.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  return { verify: vi.fn(), init: vi.fn() };
});

vi.mock("../../utils/sdk", () => ({
  createStandaloneHubClient: async () => ({
    client: {
      initRecoveryEmail: h.init,
      startRecoveryEmailOtpV2: async () => ({ otpEncryptionTargetBundle: "bundle", emailMasked: "a***@example.com" }),
      verifyRecoveryEmailV2: h.verify,
    },
  }),
}));
vi.mock("../../state/wallet-store", () => ({
  walletStore: { getState: async () => ({ hubApiKey: "k", hubBaseUrl: "https://hub.test" }) },
}));
vi.mock("../bootstrap-email", () => ({
  createEmailSessionKey: async () => ({ keyPair: {}, publicKeyHex: "02" }),
  installEmailSessionKey: vi.fn(),
  signOtpLoginWithKeyPair: vi.fn(),
}));
vi.mock("@turnkey/crypto", () => ({ encryptOtpCodeToBundle: async () => "encrypted" }));
vi.mock("../wallet-sessions", () => ({ walletSessions: {} }));
vi.mock("../SessionManager", () => ({ sessionManager: {} }));
vi.mock("../../utils/log", () => ({ log: { debug() {}, info() {}, warn() {}, error() {} } }));

const { default: SessionBootstrapper } = await import("../SessionBootstrapper");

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

async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(check()).toBe(true);
}

/** Render the unlock screen, type a code and submit it. */
async function submitCode() {
  h.init.mockResolvedValue({ challengeId: "chal-1", candidates: [{ candidateToken: "t", resourceId: "res-1" }] });
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => {
    root!.render(
      createElement(MemoryRouter, null, createElement(SessionBootstrapper, { account, onReady() {}, onCancel() {} })),
    );
  });
  await until(() => !!el.querySelector("input"));
  const input = el.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "123456");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const verify = [...el.querySelectorAll("button")].find((b) => /verify|unlock/i.test(b.textContent ?? ""))!;
  await act(async () => verify.click());
  return el;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("email unlock when verify fails", () => {
  it("sends a new code after the Hub SDK times out", async () => {
    h.verify.mockRejectedValue(
      Object.assign(new Error("WalletHub request timed out after 30000ms: /recovery/email/verify"), {
        name: "WalletHubTimeoutError",
        code: "TIMEOUT",
      }),
    );

    const el = await submitCode();

    await until(() => h.init.mock.calls.length === 2);
    expect(el.textContent).toContain("didn't come back in time");
  });

  it("leaves the code screen as it was for a wrong code", async () => {
    h.verify.mockRejectedValue(new Error("Invalid or expired code"));

    const el = await submitCode();

    await until(() => !!el.textContent?.includes("Invalid or expired code"));
    expect(h.init).toHaveBeenCalledTimes(1);
  });
});
