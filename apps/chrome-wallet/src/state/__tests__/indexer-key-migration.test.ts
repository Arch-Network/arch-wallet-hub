import { describe, it, expect } from "vitest";
import {
  LEAKED_INDEXER_API_KEY,
  migrateApiConfig,
} from "../wallet-migrations";
import { DEFAULT_INDEXER_API_KEY } from "../../utils/explorer-config";
import { INDEXER_BASE_URL } from "../../utils/explorer-config";
import { DEFAULT_HUB_API_KEY } from "../types";

// Minimal stand-in for AppState shape. migrateApiConfig only reads
// the api-config fields, so the rest can stay empty / undefined.
function makeState(overrides: Record<string, unknown> = {}): any {
  return {
    hubBaseUrl: "https://hub.arch.network",
    hubApiKey: "valid-current-hub-key",
    indexerBaseUrl: INDEXER_BASE_URL,
    indexerApiKey: undefined,
    ...overrides,
  };
}

describe("migrateApiConfig — indexer key", () => {
  it("does not write the same empty build defaults on every wallet read", () => {
    const state = makeState({ hubApiKey: "", indexerApiKey: "" });
    migrateApiConfig(state);
    expect(migrateApiConfig(state)).toBe(false);
  });

  it("fills in a missing indexer key with the build-time default", () => {
    const state = makeState({ indexerApiKey: undefined });
    const migrated = migrateApiConfig(state);
    expect(state.indexerApiKey).toBe(DEFAULT_INDEXER_API_KEY);
    expect(migrated).toBe(true);
  });

  it("snaps users off the leaked v0.1.5-v0.2.0 indexer key", () => {
    const state = makeState({ indexerApiKey: LEAKED_INDEXER_API_KEY });
    const migrated = migrateApiConfig(state);
    expect(state.indexerApiKey).toBe(DEFAULT_INDEXER_API_KEY);
    expect(state.indexerApiKey).not.toBe(LEAKED_INDEXER_API_KEY);
    expect(migrated).toBe(true);
  });

  it("reports no migration when a keyless build has nothing to fill in", () => {
    // Every read that reports a migration rewrites the keystore, and
    // every open wallet page answers a keystore write with a read.
    expect(DEFAULT_INDEXER_API_KEY).toBe("");
    expect(DEFAULT_HUB_API_KEY).toBe("");
    const state = makeState({ indexerApiKey: "", hubApiKey: "" });
    expect(migrateApiConfig(state)).toBe(false);
  });

  it("preserves a user-supplied custom key untouched", () => {
    const custom = "arch_live_some-user-specific-privileged-key";
    const state = makeState({ indexerApiKey: custom });
    migrateApiConfig(state);
    expect(state.indexerApiKey).toBe(custom);
  });

  it("preserves the build-time default when it's already set", () => {
    const state = makeState({ indexerApiKey: DEFAULT_INDEXER_API_KEY });
    migrateApiConfig(state);
    expect(state.indexerApiKey).toBe(DEFAULT_INDEXER_API_KEY);
  });

  it("the leaked key constant is the exact v0.1.5-v0.2.0 hardcoded value", () => {
    // Regression: if someone "improves" the constant they will silently
    // break the migration for every existing install. Lock the literal
    // here so any future edit shows up as a test diff that needs
    // explicit justification.
    expect(LEAKED_INDEXER_API_KEY).toBe(
      "arch_live_28FvKem4QudQx0uczFunu4plqIo1rwWpiajtkrkj2PVhSllF",
    );
  });
});

describe("migrateApiConfig — indexer base URL allowlist", () => {
  it("fills in a missing indexerBaseUrl with the default", () => {
    const state = makeState({ indexerBaseUrl: undefined });
    const migrated = migrateApiConfig(state);
    expect(state.indexerBaseUrl).toBe(INDEXER_BASE_URL);
    expect(migrated).toBe(true);
  });

  it("snaps an unallowlisted or phishing indexerBaseUrl back to default", () => {
    const state = makeState({ indexerBaseUrl: "https://evil.com/api" });
    const migrated = migrateApiConfig(state);
    expect(state.indexerBaseUrl).toBe(INDEXER_BASE_URL);
    expect(migrated).toBe(true);
  });

  it("preserves a vetted *.arch.network indexerBaseUrl", () => {
    const custom = "https://staging.arch.network/api/v1";
    const state = makeState({ indexerBaseUrl: custom });
    migrateApiConfig(state);
    expect(state.indexerBaseUrl).toBe(custom);
  });

  it("preserves a local dev indexerBaseUrl", () => {
    const devUrl = "http://localhost:8080";
    const state = makeState({ indexerBaseUrl: devUrl });
    migrateApiConfig(state);
    expect(state.indexerBaseUrl).toBe(devUrl);
  });
});
