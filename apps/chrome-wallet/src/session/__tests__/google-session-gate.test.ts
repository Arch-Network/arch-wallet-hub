// @vitest-environment happy-dom
/** A Google wallet whose signing session ended signs in with Google, never with an emailed code. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  return { signIn: vi.fn(), open: vi.fn(async (..._args: unknown[]) => {}), initEmail: vi.fn() };
});

vi.mock("../google-sign-in", () => ({
  signInWithGoogle: h.signIn,
  openGoogleSession: h.open,
  describeGoogleFailure: (e: Error) => ({ message: `Explained: ${e.message}`, useEmailCode: false }),
}));
vi.mock("../../utils/sdk", () => ({
  createStandaloneHubClient: async () => ({ client: { initRecoveryEmail: h.initEmail } }),
  getExternalUserId: async () => "install-1",
}));
vi.mock("../../state/wallet-store", () => ({ walletStore: {} }));
vi.mock("../bootstrap-email", () => ({}));
vi.mock("@turnkey/crypto", () => ({}));
vi.mock("../wallet-sessions", () => ({ walletSessions: {} }));
vi.mock("../SessionManager", () => ({ sessionManager: {} }));
vi.mock("../../utils/log", () => ({ log: { debug() {}, info() {}, warn() {}, error() {} } }));

const { default: SessionBootstrapper } = await import("../SessionBootstrapper");

const account = {
  id: "res-1",
  label: "Google Wallet",
  btcAddress: "tb1p-addr",
  publicKeyHex: "02",
  kind: "turnkey" as const,
  turnkeyResourceId: "res-1",
  organizationId: "org-1",
  authMethod: "email" as const,
  signInProvider: "google" as const,
  hubUserId: "usr_1",
  recoveryEmail: "ada@example.com",
  createdAt: 0,
};

let root: Root | null = null;
const onReady = vi.fn();
const onCancel = vi.fn();

async function render(): Promise<HTMLElement> {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => {
    root!.render(createElement(MemoryRouter, null, createElement(SessionBootstrapper, { account, onReady, onCancel })));
  });
  return el;
}

const button = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("a Google wallet's sign-in gate", () => {
  it("waits for a press, then opens the session with Google", async () => {
    const signedIn = { wallet: {}, keyPair: {} };
    h.signIn.mockResolvedValue(signedIn);
    const el = await render();
    expect(h.signIn).not.toHaveBeenCalled();

    await act(async () => button(el, "Continue with Google").click());

    expect(h.signIn).toHaveBeenCalledWith(expect.objectContaining({ loginHint: "ada@example.com" }));
    expect(h.open).toHaveBeenCalledWith(account, signedIn);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(h.initEmail).not.toHaveBeenCalled();
  });

  it("explains a failure and lets the person try again", async () => {
    h.signIn.mockRejectedValueOnce(new Error("closed"));
    const el = await render();
    await act(async () => button(el, "Continue with Google").click());
    expect(el.textContent).toContain("Explained: closed");
    expect(onReady).not.toHaveBeenCalled();
    expect(button(el, "Continue with Google").disabled).toBe(false);
    expect(button(el, "Use an email code")).toBeTruthy();
  });

  it("ignores an answer that arrives after the gate was cancelled", async () => {
    let proceed: boolean | undefined;
    let answer!: () => void;
    h.signIn.mockImplementation(async ({ onGoogleAnswer }: { onGoogleAnswer: () => boolean }) => {
      await new Promise<void>((resolve) => (answer = resolve));
      proceed = onGoogleAnswer();
      throw new Error("stopped");
    });
    const el = await render();
    await act(async () => button(el, "Continue with Google").click());
    await act(async () => root!.unmount());
    root = null;
    await act(async () => answer());
    expect(proceed).toBe(false);
    expect(h.open).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });
});
