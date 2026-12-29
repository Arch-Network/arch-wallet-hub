import { describe, expect, it } from "vitest";
import { DEFAULT_STATE } from "../types";
import { migrateState } from "../wallet-migrations";

describe("default network", () => {
  it("starts fresh installs on mainnet", () => {
    expect(DEFAULT_STATE.network).toBe("mainnet");
  });

  it("keeps an existing saved network preference", () => {
    const { state } = migrateState({ ...DEFAULT_STATE, initialized: true, network: "testnet4" });
    expect(state.network).toBe("testnet4");
  });
});
