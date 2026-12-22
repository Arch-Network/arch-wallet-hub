import { mkdtempSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs build script without type declarations
import { BUDGETS, checkBudgets } from "../../scripts/check-bundle-size.mjs";

const BUDGET = [{ file: "injected.js", maxBytes: 2_000, maxGzipBytes: 500 }];

function outputWith(contents: string | Buffer): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bundle-size-"));
  writeFileSync(path.join(dir, "injected.js"), contents);
  return dir;
}

describe("check-bundle-size", () => {
  it("guards the script injected into every page", () => {
    expect(BUDGETS.map((b: { file: string }) => b.file)).toContain("injected.js");
  });

  it("passes a file within both limits", () => {
    expect(checkBudgets(outputWith("a".repeat(1_000)), BUDGET)).toEqual([]);
  });

  it("fails a file over the raw limit", () => {
    expect(checkBudgets(outputWith("a".repeat(3_000)), BUDGET)).toEqual([
      expect.stringContaining("injected.js"),
    ]);
  });

  it("fails a file over the gzip limit", () => {
    expect(checkBudgets(outputWith(randomBytes(1_500)), BUDGET)).toEqual([
      expect.stringContaining("gzip"),
    ]);
  });

  it("fails when the file is not in the build", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "bundle-size-"));
    expect(checkBudgets(empty, BUDGET)).toEqual([expect.stringContaining("missing")]);
  });
});
