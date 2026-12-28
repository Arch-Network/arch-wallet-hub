// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import Unlock from "../Unlock";

vi.mock("../../../utils/log", () => ({
  log: { debug() {}, info() {}, warn() {}, error() {} },
}));

vi.mock("../../../state/account-hints", () => ({
  hasRecoverableAccountHint: async () => false,
  hasSeedWalletHint: async () => false,
}));

vi.mock("../../../components/ForgotPasswordHelp", () => ({
  default: () => null,
}));

vi.mock("../../../components/ArchLogoAnimated", () => ({
  default: () => null,
}));

vi.mock("../../../components/motion/SignalFieldCanvas", () => ({
  default: () => null,
}));

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addListener() {}, removeListener() {} }));
});

afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

function mount(onUnlock: (password: string) => Promise<void>) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => {
    root!.render(createElement(Unlock, { onUnlock }));
  });
}

function typePassword(password: string) {
  const input = host!.querySelector("#unlock-password") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  flushSync(() => {
    setter?.call(input, password);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(password: string) {
  typePassword(password);
  host!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(host!.querySelector("#unlock-error")).toBeTruthy();
  });
}

describe("Unlock wrong password", () => {
  it("keeps and selects the typed password after a mismatch", async () => {
    const err = Object.assign(new Error("nope"), { name: "WrongPasswordError" });
    mount(async () => {
      throw err;
    });
    await submit("mistyped-secret");
    const input = host!.querySelector("#unlock-password") as HTMLInputElement;
    expect(host!.textContent).toContain("That password didn't match. Check it and try again.");
    expect(input.value).toBe("mistyped-secret");
    await vi.waitFor(() => {
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe("mistyped-secret".length);
    });
  });

  it("clears the password after five consecutive failures", async () => {
    const err = Object.assign(new Error("nope"), { name: "WrongPasswordError" });
    mount(async () => {
      throw err;
    });
    for (let i = 0; i < 5; i++) await submit("mistyped-secret");
    expect((host!.querySelector("#unlock-password") as HTMLInputElement).value).toBe("");
  });

  it("clears the password when the page is hidden", async () => {
    mount(async () => {});
    typePassword("kept-secret");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect((host!.querySelector("#unlock-password") as HTMLInputElement).value).toBe("");
    });
  });
});
