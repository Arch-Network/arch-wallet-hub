// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import RollingNumber, { tokenizeRollingValue } from "../RollingNumber";

let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
});

function render(value: string, ariaLabel?: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  flushSync(() => {
    root!.render(createElement(RollingNumber, { value, ariaLabel }));
  });
  return host;
}

describe("tokenizeRollingValue", () => {
  it("keeps place-aligned digit keys stable across magnitude changes", () => {
    const before = tokenizeRollingValue("$99.50").filter((s) => s.kind === "digit");
    const after = tokenizeRollingValue("$100.00").filter((s) => s.kind === "digit");

    // Ones, tens, tenths, and hundredths keep identical keys when hundreds digit appears.
    expect(before.map((s) => s.key)).toEqual([
      "r0-int-1",
      "r0-int-0",
      "r0-frac-0",
      "r0-frac-1",
    ]);
    expect(after.map((s) => s.key)).toEqual([
      "r0-int-2",
      "r0-int-1",
      "r0-int-0",
      "r0-frac-0",
      "r0-frac-1",
    ]);
  });

  it("tokenizes multi-number swap rate strings without merging runs", () => {
    const slots = tokenizeRollingValue("1 BTC ≈ 84,210.50 USDC");
    const digits = slots.filter((s) => s.kind === "digit");
    expect(digits[0]).toEqual({ kind: "digit", key: "r0-int-0", digit: 1 });
    expect(digits[1]).toEqual({ kind: "digit", key: "r1-int-4", digit: 8 });
    expect(digits[digits.length - 1]).toEqual({ kind: "digit", key: "r1-frac-1", digit: 0 });
  });
});

describe("RollingNumber component", () => {
  it("exposes the full formatted numeric string to screen readers and hides visual reels", () => {
    const host = render("$1,234.56");

    const srOnly = host.querySelector(".sr-only");
    expect(srOnly?.textContent).toBe("$1,234.56");

    const reels = host.querySelector(".rolling-number-reels");
    expect(reels?.getAttribute("aria-hidden")).toBe("true");

    const tracks = [...host.querySelectorAll<HTMLElement>(".rolling-digit-track")];
    expect(tracks).toHaveLength(6);
    expect(tracks.map((t) => t.style.getPropertyValue("--digit"))).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
  });

  it("keeps the digit reels out of the clipboard", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../styles/motion.css"), "utf8");
    const rule = /\.rolling-number-reels\s*{[^}]*}/.exec(css)![0];
    expect(rule).toContain("-webkit-user-select: none;");
    expect(rule).toMatch(/\n\s*user-select: none;/);
  });

  it("updates --digit custom properties in place when the value changes", () => {
    const host = render("0.0425");
    const initialLastTrack = host.querySelectorAll<HTMLElement>(".rolling-digit-track")[4]!;
    expect(initialLastTrack.style.getPropertyValue("--digit")).toBe("5");

    flushSync(() => {
      root!.render(createElement(RollingNumber, { value: "0.0431" }));
    });

    const updatedTracks = [...host.querySelectorAll<HTMLElement>(".rolling-digit-track")];
    expect(updatedTracks[4]).toBe(initialLastTrack);
    expect(updatedTracks.map((t) => t.style.getPropertyValue("--digit"))).toEqual([
      "0",
      "0",
      "4",
      "3",
      "1",
    ]);
    expect(host.querySelector(".sr-only")?.textContent).toBe("0.0431");
  });

  it("renders plain text without digit reels when the value contains no digits", () => {
    const host = render("Unavailable");
    expect(host.textContent).toBe("Unavailable");
    expect(host.querySelector(".rolling-number-reels")).toBeNull();
    expect(host.querySelector(".rolling-digit-track")).toBeNull();
  });
});
