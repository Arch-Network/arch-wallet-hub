import { describe, expect, it } from "vitest";
import {
  canSignPreparedBtc,
  createLatestOnly,
  feeTierAfterFailedPrepare,
} from "../btc-prepare-sequence";

describe("createLatestOnly", () => {
  it("keeps only the most recent ticket current", () => {
    const gate = createLatestOnly();
    const normal = gate.begin();
    const fast = gate.begin();
    // The earlier request resolving last must not win.
    expect(gate.isCurrent(normal)).toBe(false);
    expect(gate.isCurrent(fast)).toBe(true);
  });

  it("cancel makes every outstanding ticket stale", () => {
    const gate = createLatestOnly();
    const t = gate.begin();
    gate.cancel();
    expect(gate.isCurrent(t)).toBe(false);
    expect(gate.isCurrent(gate.begin())).toBe(true);
  });
});

describe("canSignPreparedBtc", () => {
  it("allows signing a settled PSBT built at the shown tier", () => {
    expect(canSignPreparedBtc({ preparing: false, prepared: { feeTierId: "fast" }, selectedTierId: "fast" })).toBe(true);
  });

  it("blocks signing while a re-prepare is in flight", () => {
    expect(canSignPreparedBtc({ preparing: true, prepared: { feeTierId: "normal" }, selectedTierId: "fast" })).toBe(false);
    expect(canSignPreparedBtc({ preparing: true, prepared: { feeTierId: "fast" }, selectedTierId: "fast" })).toBe(false);
  });

  it("blocks signing when the PSBT is for a different tier than shown", () => {
    expect(canSignPreparedBtc({ preparing: false, prepared: { feeTierId: "normal" }, selectedTierId: "fast" })).toBe(false);
  });

  it("blocks signing with nothing prepared", () => {
    expect(canSignPreparedBtc({ preparing: false, prepared: null, selectedTierId: "normal" })).toBe(false);
  });
});

describe("feeTierAfterFailedPrepare", () => {
  it("rolls the picker back to the tier of the PSBT still on screen", () => {
    expect(feeTierAfterFailedPrepare("fast", { feeTierId: "normal" })).toBe("normal");
  });

  it("keeps the requested tier when nothing was prepared", () => {
    expect(feeTierAfterFailedPrepare("fast", null)).toBe("fast");
  });
});
