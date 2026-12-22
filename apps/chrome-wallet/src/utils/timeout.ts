/**
 * Timeouts, typed. Bundled into the page script and the service worker,
 * so it imports nothing (the Hub SDK, which marks its own timeouts with
 * the same `code`, stays out of both).
 */
export const TIMEOUT_ERROR_CODE = "TIMEOUT";

export class TimeoutError extends Error {
  readonly code = TIMEOUT_ERROR_CODE;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TimeoutError";
  }
}

/**
 * True for `TimeoutError`, for the Hub SDK's timeouts and Hub answers
 * marked `TIMEOUT`, and for what `AbortSignal.timeout` throws.
 */
export function isTimeoutError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { name, code } = err as { name?: unknown; code?: unknown };
  return name === "TimeoutError" || code === TIMEOUT_ERROR_CODE;
}

/** `promise`, or a `TimeoutError` carrying `message` after `ms`. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
