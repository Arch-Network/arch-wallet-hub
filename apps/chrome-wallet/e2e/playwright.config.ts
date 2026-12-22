import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Stands in for the build-time `define` when a test imports wallet source, as in vitest.config.ts.
Object.assign(globalThis, { __ARCH_BUILD_HUB_API_KEY__: "", __ARCH_BUILD_INDEXER_API_KEY__: "" });

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Functional extension coverage. The tests load WXT's built MV3 output and
 * use a fresh Chromium profile per test, so no developer wallet, passkey, or
 * network service is required.
 */
export default defineConfig({
  testDir: HERE,
  testMatch: ["*.spec.ts"],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  outputDir: path.join(tmpdir(), "arch-wallet-e2e-artifacts"),
});
