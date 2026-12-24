/** The auto-lock choices Settings offers, and what a long one changes. */
const EIGHT_HOURS = 8 * 60;

/** Longest choice, as in Phantom. Signing sessions share this ceiling (`session/constants.ts`). */
export const MAX_AUTO_LOCK_MINUTES = 24 * 60;

export const AUTO_LOCK_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 1, label: "1 minute" },
  { value: 5, label: "5 minutes" },
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 240, label: "4 hours" },
  { value: EIGHT_HOURS, label: "8 hours" },
  { value: MAX_AUTO_LOCK_MINUTES, label: "1 day" },
];

/**
 * Choices of 8 hours or more outlast the computer's own screen lock; under
 * that, locking the screen locks the wallet.
 */
export function staysUnlockedWhenScreenLocks(minutes: number): boolean {
  return minutes >= EIGHT_HOURS;
}
