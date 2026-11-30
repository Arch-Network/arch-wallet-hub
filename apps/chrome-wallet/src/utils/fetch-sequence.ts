/**
 * Keeps a slow response from landing on the wrong screen. Each load
 * takes a ticket and may only write state while its ticket is the
 * newest one, so switching account or network mid-load drops the old
 * account's results instead of showing them under the new one.
 */

export interface FetchTicket {
  /** True while no later load (or unmount) has superseded this one. */
  isCurrent(): boolean;
  /**
   * The previous load was for a different key (account or network), so
   * whatever is on screen belongs to it and should be cleared.
   */
  keyChanged: boolean;
}

export interface FetchSequence {
  begin(key: string): FetchTicket;
  /**
   * A check that stays true while the key shown now is still shown,
   * across refreshes of that same key. For work that outlives one load,
   * such as polling a balance after a faucet request.
   */
  watchKey(): () => boolean;
  /** Supersedes every outstanding ticket and watch, e.g. on unmount. */
  reset(): void;
}

export function createFetchSequence(): FetchSequence {
  let generation = 0;
  let shownKey: string | null = null;
  // Bumped whenever the shown key changes or the sequence is reset.
  let keyEpoch = 0;

  return {
    begin(key) {
      const id = ++generation;
      const keyChanged = shownKey !== null && shownKey !== key;
      if (shownKey !== key) keyEpoch++;
      shownKey = key;
      return { keyChanged, isCurrent: () => generation === id };
    },
    watchKey() {
      const epoch = keyEpoch;
      const key = shownKey;
      return () => key !== null && keyEpoch === epoch;
    },
    reset() {
      // Not a permanent "disposed" flag: React StrictMode unmounts and
      // remounts the same component (and its refs) in development.
      generation++;
      keyEpoch++;
      shownKey = null;
    },
  };
}
