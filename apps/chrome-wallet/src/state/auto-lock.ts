/** The auto-lock choices Settings offers, and what a long one changes. */
const DAY_MINUTES = 24 * 60;

/** Longest choice; signing sessions share this ceiling (`session/constants.ts`). */
export const MAX_AUTO_LOCK_MINUTES = 7 * DAY_MINUTES;

export const AUTO_LOCK_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 1, label: "1 minute" },
  { value: 5, label: "5 minutes" },
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 240, label: "4 hours" },
  { value: DAY_MINUTES, label: "1 day" },
  { value: MAX_AUTO_LOCK_MINUTES, label: "7 days" },
];

/**
 * Choices of a day or more outlast the computer's own screen lock; under
 * that, locking the screen locks the wallet.
 */
export function staysUnlockedWhenScreenLocks(minutes: number): boolean {
  return minutes >= DAY_MINUTES;
}
