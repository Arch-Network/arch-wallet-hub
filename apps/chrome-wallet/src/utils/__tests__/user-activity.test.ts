/**
 * The wallet must not auto-lock while someone is using it, and must not
 * flood the background with a message per mouse move.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_EVENTS,
  ACTIVITY_PING_INTERVAL_MS,
  USER_ACTIVE_MESSAGE,
  createActivityThrottle,
  reportUserActive,
  watchUserActivity,
} from "../user-activity";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createActivityThrottle", () => {
  it("sends on the first input, then at most once per interval", () => {
    const send = vi.fn();
    const t = createActivityThrottle(send, 15_000);

    t.activity();
    expect(send).toHaveBeenCalledTimes(1);

    // Typing for 14s: nothing more until the window closes.
    for (let i = 0; i < 14; i++) {
      vi.advanceTimersByTime(1_000);
      t.activity();
    }
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("reports input that came just after a send once the window ends", () => {
    // Without the trailing send, a keystroke 1s after a ping would go
    // unreported and a 1-minute auto-lock could fire 46s after it.
    const send = vi.fn();
    const t = createActivityThrottle(send, 15_000);
    t.activity();
    vi.advanceTimersByTime(1_000);
    t.activity();
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(14_000);
    expect(send).toHaveBeenCalledTimes(2);

    // Nothing else happened, so nothing else is sent.
    vi.advanceTimersByTime(60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends straight away again after a quiet interval", () => {
    const send = vi.fn();
    const t = createActivityThrottle(send, 15_000);
    t.activity();
    vi.advanceTimersByTime(20_000);
    t.activity();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("flush sends now and replaces a pending trailing send", () => {
    const send = vi.fn();
    const t = createActivityThrottle(send, 15_000);
    t.activity();
    vi.advanceTimersByTime(1_000);
    t.activity();
    t.flush();
    expect(send).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(30_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("cancel drops a pending trailing send", () => {
    const send = vi.fn();
    const t = createActivityThrottle(send, 15_000);
    t.activity();
    t.activity();
    t.cancel();
    vi.advanceTimersByTime(30_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the interval well under the shortest auto-lock setting", () => {
    expect(ACTIVITY_PING_INTERVAL_MS).toBeLessThanOrEqual(30_000);
  });
});

describe("watchUserActivity", () => {
  it("treats pointer, key, wheel, scroll and touch input as activity, and stops cleanly", () => {
    const target = new EventTarget();
    const send = vi.fn();
    const { stop } = watchUserActivity(target, send, 15_000);

    for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "scroll", "touchstart"]) {
      expect(ACTIVITY_EVENTS).toContain(type);
    }

    target.dispatchEvent(new Event("keydown"));
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_000);
    target.dispatchEvent(new Event("scroll"));
    expect(send).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1_000);
    target.dispatchEvent(new Event("pointerdown"));

    stop();
    vi.advanceTimersByTime(60_000);
    target.dispatchEvent(new Event("keydown"));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("ignores events that are not input", () => {
    const target = new EventTarget();
    const send = vi.fn();
    watchUserActivity(target, send, 15_000);
    target.dispatchEvent(new Event("focus"));
    target.dispatchEvent(new Event("resize"));
    expect(send).not.toHaveBeenCalled();
  });
});

describe("reportUserActive", () => {
  it("asks the background to restart the auto-lock countdown", () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    reportUserActive();
    expect(sendMessage).toHaveBeenCalledWith({ type: USER_ACTIVE_MESSAGE });
    expect(USER_ACTIVE_MESSAGE).toBe("USER_ACTIVE");
  });

  it("never throws when the background is gone", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: () => Promise.reject(new Error("Receiving end does not exist")),
      },
    });
    expect(() => reportUserActive()).not.toThrow();
    await Promise.resolve();

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: () => {
          throw new Error("Extension context invalidated");
        },
      },
    });
    expect(() => reportUserActive()).not.toThrow();

    vi.stubGlobal("chrome", undefined);
    expect(() => reportUserActive()).not.toThrow();
  });
});
