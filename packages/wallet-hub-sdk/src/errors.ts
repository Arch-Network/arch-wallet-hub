/**
 * Timeouts are told apart from other failures by `code`, which survives
 * what `instanceof` does not: a second copy of the SDK, another realm.
 */
export const TIMEOUT_ERROR_CODE = "TIMEOUT";

/** The Hub did not answer in time. Whether it acted on the request is unknown. */
export class WalletHubTimeoutError extends Error {
  readonly code = TIMEOUT_ERROR_CODE;
  /** How long the client waited. */
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WalletHubTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * True for both ways a Hub call times out: the client gave up waiting
 * (`WalletHubTimeoutError`), or the Hub answered that it, or something
 * behind it, did (`WalletHubError` with `code: "TIMEOUT"`).
 */
export function isWalletHubTimeoutError(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { code?: unknown }).code === TIMEOUT_ERROR_CODE
  );
}
