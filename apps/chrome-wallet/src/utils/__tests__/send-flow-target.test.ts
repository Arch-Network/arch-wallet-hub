import { describe, expect, it } from "vitest";
import {
  sameSendFlowTarget,
  sendFlowSwitch,
  sendFlowSwitchNotice,
  sendFlowTarget,
} from "../send-flow-target";

describe("send flow target", () => {
  const a = sendFlowTarget("acct-a", "testnet4");
  const aMain = sendFlowTarget("acct-a", "mainnet");
  const b = sendFlowTarget("acct-b", "testnet4");

  it("has no target without an account", () => {
    expect(sendFlowTarget(null, "testnet4")).toBeNull();
    expect(sendFlowTarget("", "testnet4")).toBeNull();
  });

  it("matches only the same account and network", () => {
    expect(sameSendFlowTarget(a, sendFlowTarget("acct-a", "testnet4"))).toBe(true);
    expect(sameSendFlowTarget(a, aMain)).toBe(false);
    expect(sameSendFlowTarget(a, b)).toBe(false);
    expect(sameSendFlowTarget(a, null)).toBe(false);
    expect(sameSendFlowTarget(null, null)).toBe(false);
  });

  it("names what changed", () => {
    expect(sendFlowSwitch(a, b)).toBe("account");
    expect(sendFlowSwitch(a, aMain)).toBe("network");
    expect(sendFlowSwitch(a, null)).toBe("account");
    expect(sendFlowSwitch(a, sendFlowTarget("acct-a", "testnet4"))).toBeNull();
  });

  it("does not treat the wallet's first load as a switch", () => {
    expect(sendFlowSwitch(null, a)).toBeNull();
  });

  it("has a notice for each change", () => {
    expect(sendFlowSwitchNotice("account")).toBe("Account changed — review again.");
    expect(sendFlowSwitchNotice("network")).toBe("Network changed — review again.");
  });
});
