// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, createRef, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import PasswordInput from "../PasswordInput";

const SRC = path.resolve(__dirname, "../..");

describe("PasswordInput", () => {
  let el: HTMLDivElement;
  let root: Root;
  const onSubmit = vi.fn((e: Event) => e.preventDefault());

  const render = (props: ComponentProps<typeof PasswordInput> = {}) =>
    flushSync(() =>
      root.render(createElement("form", null, createElement(PasswordInput, { defaultValue: "secret", ...props }))),
    );
  const input = () => el.querySelector("input")!;
  const eye = () => el.querySelector("button")!;
  const clickEye = () => flushSync(() => eye().click());

  beforeEach(() => {
    onSubmit.mockClear();
    el = document.body.appendChild(document.createElement("div"));
    el.addEventListener("submit", onSubmit);
    root = createRoot(el);
  });
  afterEach(() => {
    root.unmount();
    el.remove();
  });

  it("shows and hides what was typed, without submitting the form", () => {
    render();
    expect(input().type).toBe("password");
    expect(eye().getAttribute("aria-label")).toBe("Show password");
    expect(eye().getAttribute("aria-pressed")).toBe("false");

    clickEye();
    expect(input().type).toBe("text");
    expect(input().value).toBe("secret");
    expect(eye().getAttribute("aria-label")).toBe("Hide password");
    expect(eye().getAttribute("aria-pressed")).toBe("true");

    clickEye();
    expect(input().type).toBe("password");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("starts hidden again each time it is mounted", () => {
    render();
    clickEye();
    expect(input().type).toBe("text");
    flushSync(() => root.render(null));
    render();
    expect(input().type).toBe("password");
  });

  it("doesn't take the focus from the field", () => {
    render();
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    eye().dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it("turns off correction and spell check, hidden or shown", () => {
    render();
    for (let i = 0; i < 2; i++) {
      expect(input().getAttribute("autocapitalize")).toBe("none");
      expect(input().getAttribute("autocorrect")).toBe("off");
      expect(input().getAttribute("spellcheck")).toBe("false");
      clickEye();
    }
  });

  it("passes its ref and props to the input, and disables the eye with it", () => {
    const ref = createRef<HTMLInputElement>();
    render({ ref, id: "pw", autoComplete: "current-password", disabled: true, style: { marginBottom: 8 } });
    expect(ref.current).toBe(input());
    expect(input().id).toBe("pw");
    expect(input().getAttribute("autocomplete")).toBe("current-password");
    expect(eye().disabled).toBe(true);
    expect(el.querySelector<HTMLElement>(".password-field")!.style.marginBottom).toBe("8px");
  });
});

it("every password field in the wallet uses PasswordInput", () => {
  const plain = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) =>
      [...readFileSync(path.join(SRC, file), "utf8").matchAll(/<input\b(?:(?!\/>)[\s\S])*?type="password"(?:(?!\/>)[\s\S])*?\/>/g)].map(
        ([tag]) => `${path.basename(file)}: ${tag.match(/id="([^"]+)"/)?.[1]}`,
      ),
    );
  // Masked, but a developer setting rather than the user's password.
  expect(plain).toEqual(["Settings.tsx: settings-hub-api-key"]);
});
