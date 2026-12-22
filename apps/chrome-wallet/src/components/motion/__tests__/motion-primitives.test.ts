import { describe, expect, it } from "vitest";
import {
  SIGNAL_FIELD_HEIGHT,
  SIGNAL_FIELD_PITCH,
  computeSignalGrid,
  rippleIntensityAt,
} from "../SignalFieldCanvas";
import { updatePointerGlowPosition } from "../usePointerGlow";

describe("SignalFieldCanvas math", () => {
  it("generates a horizontally centered 14px dot lattice", () => {
    const dots = computeSignalGrid(400, SIGNAL_FIELD_HEIGHT, SIGNAL_FIELD_PITCH);
    expect(dots.length).toBeGreaterThan(100);

    const xs = [...new Set(dots.map((d) => d.x))];
    const ys = [...new Set(dots.map((d) => d.y))];
    expect(xs[1]! - xs[0]!).toBeCloseTo(SIGNAL_FIELD_PITCH, 5);
    expect(ys[1]! - ys[0]!).toBeCloseTo(SIGNAL_FIELD_PITCH, 5);

    const leftMargin = xs[0]!;
    const rightMargin = 400 - xs[xs.length - 1]!;
    expect(leftMargin).toBeCloseTo(rightMargin, 5);
  });

  it("returns an empty grid for non-positive dimensions", () => {
    expect(computeSignalGrid(0, 220)).toEqual([]);
    expect(computeSignalGrid(400, 0)).toEqual([]);
  });

  it("radiates a single mount ripple that peaks on the wavefront and ends at duration", () => {
    const maxRadius = 240;
    const earlyCenter = rippleIntensityAt(0, 10, maxRadius);
    const earlyFar = rippleIntensityAt(200, 10, maxRadius);
    expect(earlyCenter).toBeGreaterThan(earlyFar);

    const midWave = rippleIntensityAt(150, 300, maxRadius);
    expect(midWave).toBeGreaterThan(0.1);

    expect(rippleIntensityAt(50, -1, maxRadius)).toBe(0);
    expect(rippleIntensityAt(50, 920, maxRadius)).toBe(0);
    expect(rippleIntensityAt(50, 1500, maxRadius)).toBe(0);
  });
});

describe("updatePointerGlowPosition", () => {
  it("writes --mx and --my directly to inline style relative to element bounds", () => {
    const setCalls: Array<[string, string]> = [];
    const mockEl = {
      getBoundingClientRect: () => ({ left: 40, top: 100, width: 120, height: 80 }),
      style: {
        setProperty: (name: string, value: string) => {
          setCalls.push([name, value]);
        },
      },
    } as unknown as HTMLElement;

    updatePointerGlowPosition(mockEl, 95.5, 132.25);
    expect(setCalls).toEqual([
      ["--mx", "55.5px"],
      ["--my", "32.3px"],
    ]);
  });
});
