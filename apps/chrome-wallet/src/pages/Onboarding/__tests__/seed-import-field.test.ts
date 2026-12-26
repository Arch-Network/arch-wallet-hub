// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import SeedImportField from "../SeedImportField";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

function Harness() {
  const [value, setValue] = useState("");
  const [passphrase, setPassphrase] = useState("");
  return createElement(SeedImportField, {
    value,
    passphrase,
    onChange: setValue,
    onPassphrase: setPassphrase,
  });
}

function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => {
    root!.render(createElement(Harness));
  });
}

describe("SeedImportField paste", () => {
  it("reads the clipboard only after the Paste button is clicked", async () => {
    const readText = vi.fn(async () => "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    mount();
    expect(readText).not.toHaveBeenCalled();
    host!.querySelector("button")!.click();
    await vi.waitFor(() => {
      expect((host!.querySelector("textarea") as HTMLTextAreaElement).value).toContain("abandon");
    });
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it("focuses the field and shows a keyboard fallback when clipboard read is blocked", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
    });
    mount();
    const textarea = host!.querySelector("textarea") as HTMLTextAreaElement;
    host!.querySelector("button")!.click();
    await vi.waitFor(() => {
      expect(host!.textContent).toContain("Press Cmd+V / Ctrl+V to paste");
    });
    expect(document.activeElement).toBe(textarea);
    expect(textarea.getAttribute("autocomplete")).toBe("off");
    expect(textarea.getAttribute("autocorrect")).toBe("off");
    expect(textarea.getAttribute("autocapitalize")).toBe("off");
    expect(textarea.getAttribute("spellcheck")).toBe("false");
  });
});
