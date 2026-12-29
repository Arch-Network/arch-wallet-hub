// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import PasswordInput from "../PasswordInput";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
});

describe("PasswordInput", () => {
  it("toggles visibility with an accessible button that does not submit", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(createElement(PasswordInput, { id: "pw", defaultValue: "secret", autoComplete: "current-password" }));
    });
    const input = host.querySelector("input")!;
    const toggle = host.querySelector("button")!;
    expect(input.type).toBe("password");
    expect(toggle.type).toBe("button");
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    toggle.click();
    flushSync(() => {});
    expect(host.querySelector("input")!.type).toBe("text");
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Hide password");
  });
});
