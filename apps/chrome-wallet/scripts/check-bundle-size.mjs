#!/usr/bin/env node
/**
 * Post-build guard: fail if a startup-critical script outgrows its budget.
 *
 * `injected.js` and `content.js` run on every page the user visits, so one
 * stray import (a wallet SDK, the wallet store) costs every site hundreds
 * of kilobytes. `background.js` is re-parsed on every service-worker wake.
 * Raise a budget only for code that has to be there.
 *
 * Self-contained: pure Node, no deps.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const KIB = 1024;

export const BUDGETS = [
  { file: "injected.js", maxBytes: 24 * KIB, maxGzipBytes: 8 * KIB },
  { file: "content-scripts/content.js", maxBytes: 16 * KIB, maxGzipBytes: 6 * KIB },
  { file: "background.js", maxBytes: 400 * KIB, maxGzipBytes: 130 * KIB },
];

/** One line per budget that `outputDir` breaks or can't be checked against. */
export function checkBudgets(outputDir, budgets = BUDGETS) {
  return budgets.flatMap(({ file, maxBytes, maxGzipBytes }) => {
    let source;
    try {
      source = readFileSync(join(outputDir, file));
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      return [`${file} is missing from the build output`];
    }
    const gzipBytes = gzipSync(source, { level: 9 }).length;
    const over = [];
    if (source.length > maxBytes) over.push(`${file} is ${source.length} bytes, budget ${maxBytes}`);
    if (gzipBytes > maxGzipBytes) over.push(`${file} is ${gzipBytes} bytes gzipped, budget ${maxGzipBytes}`);
    return over;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outputDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", ".output", "chrome-mv3");
  const failures = checkBudgets(outputDir);
  if (failures.length > 0) {
    console.error(`[check-bundle-size] FAIL:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`[check-bundle-size] OK: ${BUDGETS.map((b) => b.file).join(", ")} within budget.`);
}
