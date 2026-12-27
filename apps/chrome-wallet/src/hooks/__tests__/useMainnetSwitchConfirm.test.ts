// @vitest-environment happy-dom
/**
 * Every network switch (header menu, Settings) asks before the first
 * move to mainnet on this install.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { MAINNET_CONFIRMED_KEY } from "../../utils/mainnet-confirm";
import { useMainnetSwitchConfirm, type MainnetSwitchConfirm } from "../useMainnetSwitchConfirm";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;

let stored: Record<string, unknown>;
let root: Root | null = null;
let gate: MainnetSwitchConfirm;
let apply: ReturnType<typeof vi.fn<Parameters<typeof useMainnetSwitchConfirm>[0]>>;

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  stored = {};
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: stored[key] }),
        set: async (items: Record<string, unknown>) => Object.assign(stored, items),
      },
    },
  };
  apply = vi.fn(async () => {});
  function Probe() {
    gate = useMainnetSwitchConfirm(apply);
    return null;
  }
  root = createRoot(document.createElement("div"));
  flushSync(() => root!.render(createElement(Probe)));
});

afterEach(() => {
  root?.unmount();
  root = null;
  delete (globalThis as any).chrome;
});

describe("useMainnetSwitchConfirm", () => {
  it("asks before the first switch to mainnet, and switches only once confirmed", async () => {
    await gate.request("mainnet", "testnet4");
    await settle();
    expect(gate.confirming).toBe(true);
    expect(apply).not.toHaveBeenCalled();

    await gate.confirm();
    await settle();
    expect(gate.confirming).toBe(false);
    expect(apply).toHaveBeenCalledWith("mainnet");
    expect(stored[MAINNET_CONFIRMED_KEY]).toBe(true);
  });

  it("does not switch when the user cancels", async () => {
    await gate.request("mainnet", "testnet4");
    await settle();
    gate.cancel();
    await settle();
    expect(gate.confirming).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(stored[MAINNET_CONFIRMED_KEY]).toBeUndefined();
  });

  it("switches straight away once mainnet was confirmed on this install", async () => {
    stored[MAINNET_CONFIRMED_KEY] = true;
    await gate.request("mainnet", "testnet4");
    await settle();
    expect(gate.confirming).toBe(false);
    expect(apply).toHaveBeenCalledWith("mainnet");
  });

  it("never asks to go back to testnet, and ignores the current network", async () => {
    await gate.request("testnet4", "mainnet");
    expect(apply).toHaveBeenCalledWith("testnet4");
    apply.mockClear();
    await gate.request("mainnet", "mainnet");
    await settle();
    expect(apply).not.toHaveBeenCalled();
    expect(gate.confirming).toBe(false);
  });
});
