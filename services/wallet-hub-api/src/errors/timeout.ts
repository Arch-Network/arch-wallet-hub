/**
 * The `code` a Hub error body carries when the Hub gave up waiting on an
 * upstream. The SDK and the wallet read it to tell a timeout from a failure.
 */
export const TIMEOUT_ERROR_CODE = "TIMEOUT";

/** An upstream (indexer, Arch node, Turnkey) did not answer in time. */
export class UpstreamTimeoutError extends Error {
  readonly code = TIMEOUT_ERROR_CODE;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "UpstreamTimeoutError";
  }
}

/** True for `UpstreamTimeoutError` and for what `AbortSignal.timeout` throws. */
export function isTimeoutError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { name, code } = err as { name?: unknown; code?: unknown };
  return name === "TimeoutError" || code === TIMEOUT_ERROR_CODE;
}

/** Spread into an error body: `code` when `err` is a timeout, nothing otherwise. */
export function timeoutCodeOf(err: unknown): { code?: typeof TIMEOUT_ERROR_CODE } {
  return isTimeoutError(err) ? { code: TIMEOUT_ERROR_CODE } : {};
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UpstreamTimeoutError(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
