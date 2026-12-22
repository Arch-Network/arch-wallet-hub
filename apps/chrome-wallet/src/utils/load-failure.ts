import { isIndexerAuthError, isIndexerNotFoundError, isIndexerRateLimitError } from "./indexer";
import { isTimeoutError } from "./timeout";

/**
 * Whether a failed indexer read only means "nothing here yet" (the
 * indexer 404s an address it has never seen), so the page can show its
 * empty state. Every other failure is an unknown result, not an empty one.
 */
export function isEmptyResultError(err: unknown): boolean {
  return isIndexerNotFoundError(err) && !isIndexerAuthError(err) && !isIndexerRateLimitError(err);
}

/** Short message for a read that failed; `what` is e.g. "your tokens". */
export function loadFailureMessage(err: unknown, what: string): string {
  if (isIndexerRateLimitError(err)) return `Too many requests while loading ${what}. Try again in a moment.`;
  if (isTimeoutError(err)) return `Loading ${what} timed out. Try again.`;
  return `Couldn't load ${what}. Check your connection and try again.`;
}
