/** A wallet page must not wait forever on a service worker that never answers. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vault } from "../vault-client";

describe("vault calls to a silent service worker", () => {
  const sendMessage = vi.fn(() => new Promise<never>(() => {}));

  beforeEach(() => {
    vi.useFakeTimers();
    sendMessage.mockClear();
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("fails a write after 20s without sending it again", async () => {
    const failed = expect(vault.setActiveAccount("a")).rejects.toThrow(/before it could answer/);
    await vi.advanceTimersByTimeAsync(20_000);
    await failed;
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("retries a read once, then fails", async () => {
    const failed = expect(vault.getState()).rejects.toThrow(/before it could answer/);
    await vi.advanceTimersByTimeAsync(40_000);
    await failed;
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
