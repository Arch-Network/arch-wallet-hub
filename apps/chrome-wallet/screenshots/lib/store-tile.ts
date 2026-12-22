import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { CANVAS_H, CANVAS_W, type CanvasTheme } from "./composite";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

export interface TileCopy {
  headline: string;
  /** Second headline line, set in Arch orange. */
  accent: string;
  body: string;
}

// Mirrors the surface, text and border tokens in src/styles/global.css.
const PALETTE = {
  light: { canvas: "#f2f2f2", ink: "#16161a", secondary: "#5c5c64", border: "#e5e5e8", shadow: "0.14" },
  dark: { canvas: "#08080a", ink: "#f3f2ee", secondary: "#a1a1a9", border: "#2a2a30", shadow: "0.6" },
} as const;

const dataUri = (file: string, mime: string): string =>
  `data:${mime};base64,${readFileSync(path.join(PUBLIC_DIR, file)).toString("base64")}`;

function tileHtml(popup: Buffer, theme: CanvasTheme, copy: TileCopy): string {
  const c = PALETTE[theme];
  return `<!doctype html>
<style>
  @font-face {
    font-family: "Hanken Grotesk";
    src: url(${dataUri("fonts/hanken-grotesk.woff2", "font/woff2")});
    font-weight: 100 900;
  }
  * { margin: 0; box-sizing: border-box; }
  body {
    width: ${CANVAS_W}px; height: ${CANVAS_H}px; overflow: hidden; position: relative;
    font-family: "Hanken Grotesk"; color: ${c.ink};
    background: radial-gradient(circle at 0% 100%, rgba(255, 94, 0, 0.2), transparent 45%), ${c.canvas};
  }
  .copy { position: absolute; left: 88px; top: 0; bottom: 0; width: 560px;
    display: flex; flex-direction: column; justify-content: center; }
  .lockup { display: flex; align-items: center; gap: 14px; font-size: 26px; font-weight: 700; }
  .lockup img { width: 48px; height: 48px; }
  h1 { margin: 40px 0 24px; font-size: 68px; line-height: 1.08; letter-spacing: -0.02em; }
  h1 span { display: block; color: #ff5e00; }
  p { max-width: 460px; font-size: 24px; line-height: 1.45; color: ${c.secondary}; }
  .popup { position: absolute; right: 92px; top: 40px; height: 720px;
    border-radius: 22px; outline: 1px solid ${c.border};
    box-shadow: 0 18px 50px rgba(0, 0, 0, ${c.shadow}); }
</style>
<div class="copy">
  <div class="lockup"><img src="${dataUri("icon/128.png", "image/png")}" alt="">Arch Wallet</div>
  <h1>${copy.headline}<span>${copy.accent}</span></h1>
  <p>${copy.body}</p>
</div>
<img class="popup" src="data:image/png;base64,${popup.toString("base64")}" alt="">`;
}

/** A 1280x800 store screenshot, as the 24-bit PNG the Web Store asks for. */
export async function renderTile(
  page: Page,
  popup: Buffer,
  theme: CanvasTheme,
  copy: TileCopy,
): Promise<Buffer> {
  await page.setViewportSize({ width: CANVAS_W, height: CANVAS_H });
  await page.setContent(tileHtml(popup, theme, copy));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode()));
  });
  const png = await page.screenshot({ scale: "css" });
  return sharp(png).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
}
