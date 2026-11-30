/**
 * Tells the background the wallet UI is in use, so it pushes the
 * auto-lock alarm back. The background reschedules the alarm on every
 * `USER_ACTIVE` it gets; chrome.idle alone can't keep the wallet open,
 * because its "active" event only fires after the system went idle.
 */

export const USER_ACTIVE_MESSAGE = "USER_ACTIVE";

/** Send at most one `USER_ACTIVE` this often while the user keeps interacting. */
export const ACTIVITY_PING_INTERVAL_MS = 15_000;

/**
 * Input that counts as using the wallet. Listened for in the capture
 * phase on the window, so `scroll` (which doesn't bubble) is seen too.
 */
export const ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "scroll",
  "touchstart",
] as const;

/** Ask the background to restart the auto-lock countdown now. */
export function reportUserActive(): void {
  try {
    const sent = chrome.runtime?.sendMessage?.({ type: USER_ACTIVE_MESSAGE });
    // A closing background answers with a rejected promise; nothing to do.
    if (sent && typeof (sent as Promise<unknown>).catch === "function") {
      (sent as Promise<unknown>).catch(() => {});
    }
  } catch {
    /* extension context gone (e.g. reloaded) */
  }
}

export interface ActivityThrottle {
  /** Input happened. Sends now, or once the current window ends. */
  activity(): void;
  /** Send now regardless of the window (navigation, a changed setting). */
  flush(): void;
  /** Drop any send waiting for the window to end. */
  cancel(): void;
}

/**
 * Leading + trailing throttle: the first input sends straight away, and
 * input during the following `intervalMs` sends once more when that
 * window ends. The trailing send matters: without it, input just after
 * a send would go unreported, and the wallet could lock `intervalMs`
 * sooner than the user's auto-lock setting after their last keystroke.
 */
export function createActivityThrottle(
  send: () => void,
  intervalMs: number = ACTIVITY_PING_INTERVAL_MS,
  clock: {
    now: () => number;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  } = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): ActivityThrottle {
  let lastSentAt = -Infinity;
  let trailing: unknown = null;

  const cancel = () => {
    if (trailing !== null) {
      clock.clearTimeout(trailing);
      trailing = null;
    }
  };

  const flush = () => {
    cancel();
    lastSentAt = clock.now();
    send();
  };

  const activity = () => {
    const elapsed = clock.now() - lastSentAt;
    if (elapsed >= intervalMs) {
      flush();
      return;
    }
    if (trailing === null) {
      trailing = clock.setTimeout(() => {
        trailing = null;
        flush();
      }, intervalMs - elapsed);
    }
  };

  return { activity, flush, cancel };
}

/**
 * Report activity from input on `target` (the popup / side panel
 * window). Returns the throttle, for an immediate `flush()`, and a
 * function that removes the listeners.
 */
export function watchUserActivity(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  send: () => void = reportUserActive,
  intervalMs: number = ACTIVITY_PING_INTERVAL_MS,
): { throttle: ActivityThrottle; stop: () => void } {
  const throttle = createActivityThrottle(send, intervalMs);
  const onActivity = () => throttle.activity();
  const options: AddEventListenerOptions = { capture: true, passive: true };
  for (const type of ACTIVITY_EVENTS) target.addEventListener(type, onActivity, options);
  return {
    throttle,
    stop: () => {
      for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onActivity, options);
      throttle.cancel();
    },
  };
}
