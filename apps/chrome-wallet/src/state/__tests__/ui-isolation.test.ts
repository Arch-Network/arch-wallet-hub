/**
 * Wallet pages must not load the modules that hold the encryption key or
 * the decrypted phrases: a page with its own copy could be made to unlock
 * the keystore for itself.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const WORKER_ONLY = [
  "src/crypto/keystore.ts",
  "src/state/wallet-vault.ts",
  "src/state/spend-ledger.ts",
  "src/state/spend-policy.ts",
  "src/messaging/vault-host.ts",
  "src/prime/funding-service.ts",
  "src/prime/funding-signer.ts",
  "src/prime/turnkey-stamp.ts",
  "src/prime/btc-bridge.ts",
  "src/prime/ausd-bridge.ts",
];

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (!base) return null;
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]
    .find((path) => existsSync(path) && statSync(path).isFile()) ?? null;
}

/** Every module of ours that `entry` loads, statically or lazily. */
function modulesLoadedBy(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) return;
    const source = readFileSync(file, "utf8");
    const imports = source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\w*{][^;"']*?\sfrom\s*)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g);
    for (const [, fixed, lazy] of imports) {
      const path = resolveImport(file, (fixed ?? lazy)!);
      if (path) visit(path);
    }
  };
  visit(join(ROOT, entry));
  return [...seen].map((file) => relative(ROOT, file));
}

const PAGE_ENTRIES = ["popup", "sidepanel"].flatMap((page) =>
  readdirSync(join(ROOT, "entrypoints", page))
    .filter((file) => /^main\.tsx?$/.test(file))
    .map((file) => `entrypoints/${page}/${file}`),
);

describe("modules loaded by each part of the extension", () => {
  it("the service worker loads the ones that hold the key", () => {
    expect(modulesLoadedBy("entrypoints/background.ts")).toEqual(expect.arrayContaining(WORKER_ONLY));
  });

  it("covers both wallet pages", () => {
    expect(PAGE_ENTRIES).toHaveLength(2);
  });

  it.each(PAGE_ENTRIES)("%s doesn't", (entry) => {
    const loaded = modulesLoadedBy(entry);
    // The walk reaches the pages and the facade they call.
    expect(loaded).toEqual(expect.arrayContaining(["src/state/wallet-store.ts", "src/pages/Approve/Approve.tsx"]));
    expect(loaded.filter((file) => WORKER_ONLY.includes(file))).toEqual([]);
  });
});
