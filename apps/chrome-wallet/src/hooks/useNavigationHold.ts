/**
 * Keeps the user on the current screen while something on it must not be
 * unmounted, such as a signature whose receipt it will show. The wallet's
 * navigation controls read this and disable themselves.
 */
import { useEffect, useSyncExternalStore } from "react";

let holds = 0;
const listeners = new Set<() => void>();

function change(by: number): void {
  holds += by;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useHoldNavigation(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    change(1);
    return () => change(-1);
  }, [active]);
}

export function useNavigationHeld(): boolean {
  return useSyncExternalStore(subscribe, () => holds > 0);
}
