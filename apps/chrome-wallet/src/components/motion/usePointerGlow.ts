import { useMemo, type PointerEvent } from "react";

const FINE_POINTER_QUERY = "(hover: hover) and (pointer: fine)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function canTrackPointerGlow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return (
    window.matchMedia(FINE_POINTER_QUERY).matches &&
    !window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

/**
 * Writes local pointer coordinates (`--mx`, `--my`) directly onto an element's
 * inline style so CSS `@property` specular borders track the cursor with zero
 * React re-renders.
 */
export function updatePointerGlowPosition(
  element: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  const rect = element.getBoundingClientRect();
  element.style.setProperty("--mx", `${(clientX - rect.left).toFixed(1)}px`);
  element.style.setProperty("--my", `${(clientY - rect.top).toFixed(1)}px`);
}

function handlePointerMove(event: PointerEvent<HTMLElement>): void {
  if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
    return;
  }
  if (!canTrackPointerGlow()) return;
  updatePointerGlowPosition(event.currentTarget, event.clientX, event.clientY);
}

const POINTER_GLOW_PROPS = Object.freeze({
  onPointerMove: handlePointerMove,
});

/**
 * Returns stable pointer event props that update `--mx` / `--my` directly on
 * the target element without triggering React state updates or re-renders.
 */
export function usePointerGlow(): { onPointerMove: (event: PointerEvent<HTMLElement>) => void } {
  return useMemo(() => POINTER_GLOW_PROPS, []);
}
