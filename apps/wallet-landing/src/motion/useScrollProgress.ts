import { useEffect, useRef, type RefObject } from "react";

export interface ScrollSectionMetrics {
  top: number;
  height: number;
  viewportHeight: number;
}

/**
 * Clamp a value into [0, 1].
 */
export function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Smooth cubic hermite interpolation on [0, 1].
 */
export function smoothstep(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/**
 * Drives GPU-friendly scroll progress (`0` to `1`) for a section without
 * forcing layout reads inside the scroll hot path. Offsets are cached on
 * mount and updated only on resize / ResizeObserver events.
 *
 * `mode`:
 * - `"sticky"`: 0 when section top meets viewport top, 1 when section bottom
 *   meets viewport bottom (for tall sticky scrollytelling runways).
 * - `"enter"`: 0 when section top enters viewport bottom, 1 when section
 *   reaches its resting center/top band (for zoom-in reveals).
 * - `"through"`: 0 as section enters viewport bottom, 1 as section leaves
 *   viewport top (for continuous depth parallax).
 */
export function useScrollProgress(
  ref: RefObject<HTMLElement | null>,
  options: {
    mode: "sticky" | "enter" | "through";
    cssVar?: string;
    onProgress?: (progress: number) => void;
    disabled?: boolean;
  },
): void {
  const onProgressRef = useRef(options.onProgress);
  onProgressRef.current = options.onProgress;

  const { mode, cssVar = "--p", disabled = false } = options;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

    let metrics: ScrollSectionMetrics = {
      top: 0,
      height: 1,
      viewportHeight: window.innerHeight || 900,
    };
    let rafId = 0;
    let lastProgress = -1;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      metrics = {
        top: rect.top + window.scrollY,
        height: Math.max(el.offsetHeight, 1),
        viewportHeight: Math.max(window.innerHeight, 1),
      };
    };

    const computeProgress = (): number => {
      if (disabled || reducedMotionQuery.matches) {
        return mode === "enter" ? 1 : 0;
      }

      const scrollY = window.scrollY;
      const { top, height, viewportHeight } = metrics;

      if (mode === "sticky") {
        const travel = Math.max(height - viewportHeight, 1);
        return clamp01((scrollY - top) / travel);
      }

      if (mode === "enter") {
        const start = top - viewportHeight * 0.92;
        const end = top - viewportHeight * 0.18;
        return clamp01((scrollY - start) / Math.max(end - start, 1));
      }

      const start = top - viewportHeight;
      const end = top + height;
      return clamp01((scrollY - start) / Math.max(end - start, 1));
    };

    const flush = () => {
      rafId = 0;
      const progress = computeProgress();
      if (Math.abs(progress - lastProgress) < 0.0004) return;
      lastProgress = progress;
      el.style.setProperty(cssVar, progress.toFixed(4));
      onProgressRef.current?.(progress);
    };

    const schedule = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(flush);
    };

    const handleResize = () => {
      measure();
      lastProgress = -1;
      schedule();
    };

    measure();
    flush();

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });
    reducedMotionQuery.addEventListener("change", handleResize);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(handleResize)
        : null;
    resizeObserver?.observe(el);

    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", handleResize);
      reducedMotionQuery.removeEventListener("change", handleResize);
      resizeObserver?.disconnect();
    };
  }, [ref, mode, cssVar, disabled]);
}
