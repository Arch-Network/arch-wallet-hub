// @vitest-environment happy-dom
/**
 * "Continue with Google" in onboarding and Add wallet: the password still
 * seals the wallet, the wallet is stored, and a failure leaves a way on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  return {
    signIn: vi.fn(),
    open: vi.fn(async (..._args: unknown[]) => {}),
    describe: vi.fn(),
    completeOnboarding: vi.fn(async (..._args: unknown[]) => {}),
    addAccount: vi.fn(async (..._args: unknown[]) => {}),
    setInstallId: vi.fn(async (..._args: unknown[]) => {}),
  };
});

const ACCOUNT = { id: "res-1", label: "Google Wallet", signInProvider: "google" };

vi.mock("../../../session/google-sign-in", () => ({
  signInWithGoogle: h.signIn,
  openGoogleSession: h.open,
  describeGoogleFailure: h.describe,
  googleAccount: () => ACCOUNT,
}));
vi.mock("../../../state/wallet-store", () => ({
  walletStore: {
    completeOnboarding: h.completeOnboarding,
    addAccount: h.addAccount,
    setInstallId: h.setInstallId,
    getState: async () => ({ accounts: [] }),
  },
}));
vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
  applyDiagnosticsRuntime() {},
}));
vi.mock("../../../components/motion/SignalFieldCanvas", () => ({ default: () => null }));

const { default: Onboarding } = await import("../Onboarding");

let root: Root | null = null;
const onComplete = vi.fn();

async function render(addMode = false): Promise<HTMLElement> {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => {
    root!.render(createElement(MemoryRouter, null, createElement(Onboarding, { onComplete, addMode })));
  });
  return el;
}

const button = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;
const click = (el: HTMLElement, name: string) => act(async () => button(el, name).click());

async function type(el: HTMLElement, id: string, value: string) {
  const input = el.querySelector<HTMLInputElement>(`#${id}`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Welcome, then the name, then the password, up to the last button. */
async function reachGoogleButton(el: HTMLElement) {
  await click(el, "Continue with Google");
  expect(el.querySelector("#onboarding-email")).toBeNull();
  await click(el, "Continue");
  expect(button(el, "Continue with Google").disabled).toBe(true);
  await type(el, "onboarding-password", "test-password-1");
  await type(el, "onboarding-password-confirm", "test-password-1");
}

beforeEach(() => {
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  vi.stubGlobal("chrome", { storage: { local: area, session: area, onChanged: { addListener() {}, removeListener() {} } } });
  h.signIn.mockImplementation(async ({ onGoogleAnswer }: { onGoogleAnswer: () => boolean }) => {
    if (!onGoogleAnswer()) throw new Error("cancelled");
    return { wallet: {}, keyPair: {} };
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Continue with Google", () => {
  it("seals the wallet under the password, then opens its signing session", async () => {
    const el = await render();
    await reachGoogleButton(el);
    expect(h.signIn).not.toHaveBeenCalled();
    await click(el, "Continue with Google");
    expect(h.completeOnboarding).toHaveBeenCalledWith("test-password-1", ACCOUNT);
    expect(h.open.mock.invocationCallOrder[0]).toBeGreaterThan(h.completeOnboarding.mock.invocationCallOrder[0]!);
    // The wallet has its own Hub user; the install keeps its own.
    expect(h.setInstallId).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("adds the wallet beside the ones already here, without a password", async () => {
    const el = await render(true);
    await click(el, "Continue with Google");
    await click(el, "Continue with Google");
    expect(h.addAccount).toHaveBeenCalledWith(ACCOUNT);
    expect(h.completeOnboarding).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("finishes even if the signing session doesn't open", async () => {
    h.open.mockRejectedValueOnce(new Error("no session"));
    const el = await render(true);
    await click(el, "Continue with Google");
    await click(el, "Continue with Google");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("keeps the person on the button after a failure", async () => {
    h.signIn.mockRejectedValueOnce(new Error("x"));
    h.describe.mockReturnValue({ message: "The Google window closed.", useEmailCode: false });
    const el = await render();
    await reachGoogleButton(el);
    await click(el, "Continue with Google");
    expect(el.textContent).toContain("The Google window closed.");
    expect(button(el, "Use an email code")).toBeUndefined();
    expect(button(el, "Continue with Google").disabled).toBe(false);
    expect(h.completeOnboarding).not.toHaveBeenCalled();
  });

  it("leads the owner of an email wallet to the email code", async () => {
    h.signIn.mockRejectedValueOnce(new Error("x"));
    h.describe.mockReturnValue({ message: "An Arch wallet already uses this email.", useEmailCode: true });
    const el = await render();
    await reachGoogleButton(el);
    await click(el, "Continue with Google");
    await click(el, "Use an email code");
    expect(el.querySelector("#onboarding-email")).not.toBeNull();
    expect(el.textContent).not.toContain("already uses this email");
  });

  it("stores nothing when cancelled while Google is open", async () => {
    let answer!: () => void;
    h.signIn.mockImplementation(async ({ onGoogleAnswer }: { onGoogleAnswer: () => boolean }) => {
      await new Promise<void>((resolve) => (answer = resolve));
      if (!onGoogleAnswer()) throw new Error("cancelled");
      return { wallet: {}, keyPair: {} };
    });
    const el = await render(true);
    await click(el, "Continue with Google");
    await click(el, "Continue with Google");
    await click(el, "Cancel and go back");
    await act(async () => answer());
    expect(h.addAccount).not.toHaveBeenCalled();
    expect(el.textContent).toContain("cancelled");
  });
});
