import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// WCAG AA for the small tinted labels: each text token against its own tint
// on every surface it can sit on. e2e/visual-qa.spec.ts checks the rendered result.
const css = readFileSync(new URL("../global.css", import.meta.url), "utf8");

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1], m[2]]));
}

const light = tokens(":root");
const themes = { light, dark: { ...light, ...tokens('[data-theme="dark"]') } };

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const over = (tint: number[], alpha: number, base: number[]) => tint.map((v, i) => v * alpha + base[i] * (1 - alpha));
const luminance = (color: number[]) =>
  color
    .map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** [label, text token, tint token, strongest tint alpha] */
const PAIRS: Array<[string, string, string, number]> = [
  ["Recovery phrase / passkey badge", "--color-positive-text", "--color-positive", 0.12],
  ["email badge", "--color-usd-text", "--color-usd", 0.12],
  ["linked wallet badge", "--color-warning-text", "--color-warning", 0.16],
  ["watch badge", "--text-secondary", "--text-muted", 0.12],
  ["BTC icon", "--color-btc-text", "--color-btc", 0.15],
  ["MAX button", "--color-primary-chip-text", "--color-primary", 0.24],
  ["tx ref", "--text-muted", "--text-muted", 0],
];
const SURFACES = ["--surface-card", "--surface-app", "--surface-subtle", "--surface-input"];

describe.each(Object.entries(themes))("%s theme contrast", (_, theme) => {
  it.each(PAIRS)("%s is at least 4.5:1", (_label, text, tint, alpha) => {
    for (const surface of SURFACES) {
      const background = over(rgb(theme[tint]), alpha, rgb(theme[surface]));
      expect(ratio(rgb(theme[text]), background), surface).toBeGreaterThanOrEqual(4.5);
    }
  });
});

it("the tx ref is not faded below its token", () => {
  expect(/\.tx-activity-ref\s*{[^}]*}/.exec(css)![0]).not.toContain("opacity");
});
