import { useEffect, useRef } from "react";

export const SIGNAL_FIELD_PITCH = 14;
export const SIGNAL_FIELD_HEIGHT = 220;
const RIPPLE_DURATION_MS = 920;
const IDLE_SLEEP_MS = 400;
const POINTER_RADIUS = 88;
const SPRING_STIFFNESS = 180;
const SPRING_DAMPING = 22;
const REST_EPSILON = 0.002;
const MAX_DPR = 2.5;

const BRAND_RGB: readonly [number, number, number] = [255, 94, 0];
const LIGHT_DOT_RGB: readonly [number, number, number] = [22, 22, 26];
const DARK_DOT_RGB: readonly [number, number, number] = [214, 210, 202];
const LIGHT_BASE_ALPHA = 0.09;
const DARK_BASE_ALPHA = 0.13;

export interface SignalDot {
  x: number;
  y: number;
}

/** Generates a horizontally centered dot-matrix lattice at `pitch` CSS pixels. */
export function computeSignalGrid(
  width: number,
  height: number,
  pitch: number = SIGNAL_FIELD_PITCH,
): SignalDot[] {
  if (width <= 0 || height <= 0 || pitch <= 0) return [];
  const cols = Math.max(1, Math.floor((width - 8) / pitch) + 1);
  const rows = Math.max(1, Math.floor((height - 12) / pitch) + 1);
  const offsetX = (width - (cols - 1) * pitch) / 2;
  const offsetY = 10;
  const dots: SignalDot[] = new Array(cols * rows);
  let idx = 0;
  for (let row = 0; row < rows; row++) {
    const y = offsetY + row * pitch;
    for (let col = 0; col < cols; col++) {
      dots[idx++] = { x: offsetX + col * pitch, y };
    }
  }
  return dots;
}

/** Computes the normalized [0..1] `#FF5E00` ignition ripple strength at distance `dist`. */
export function rippleIntensityAt(
  dist: number,
  elapsedMs: number,
  maxRadius: number,
  durationMs: number = RIPPLE_DURATION_MS,
): number {
  if (elapsedMs < 0 || elapsedMs >= durationMs || maxRadius <= 0) return 0;
  const progress = elapsedMs / durationMs;
  const eased = 1 - Math.pow(1 - progress, 3);
  const front = eased * maxRadius;
  const bandWidth = 34;
  const delta = dist - front;
  const envelope = Math.exp(-(delta * delta) / (2 * bandWidth * bandWidth));
  const fade = Math.pow(1 - progress, 0.85);
  return envelope * fade;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function hasFinePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.getAttribute("data-theme") === "dark";
}

interface SignalFieldCanvasProps {
  /** Fallback Y center (CSS px) for the mount ripple when `.arch-hero-mark` is absent. */
  originY?: number;
}

/**
 * DPR-scaled Canvas2D dot-matrix lattice pinned to the top header band of
 * Onboarding and Unlock. Radiates a single synchronized `#FF5E00` ignition
 * ripple on mount, reacts to fine pointers with damped spring physics, and
 * auto-sleeps rAF after ~400ms of inactivity (0% idle CPU).
 */
export default function SignalFieldCanvas({ originY = 72 }: SignalFieldCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = canvas.clientWidth || 400;
    const height = SIGNAL_FIELD_HEIGHT;
    let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    let dots: SignalDot[] = [];
    let energy = new Float32Array(0);
    let velocity = new Float32Array(0);
    let distFromOrigin = new Float32Array(0);
    let maxRippleRadius = 240;

    let reduced = prefersReducedMotion();
    let dark = isDarkTheme();
    let mountTime = performance.now();
    let rippleDone = reduced;

    let pointerX = -9999;
    let pointerY = -9999;
    let pointerInside = false;
    let lastPointerMove = -Infinity;

    let rafId = 0;
    let lastFrameTime = 0;

    const resolveOrigin = (): { x: number; y: number } => {
      const parent = canvas.parentElement;
      const mark = parent?.querySelector(".arch-hero-mark");
      if (mark) {
        const canvasRect = canvas.getBoundingClientRect();
        const markRect = mark.getBoundingClientRect();
        if (canvasRect.width > 0 && markRect.width > 0) {
          return {
            x: markRect.left - canvasRect.left + markRect.width / 2,
            y: markRect.top - canvasRect.top + markRect.height / 2,
          };
        }
      }
      return { x: width / 2, y: originY };
    };

    const rebuildGrid = () => {
      width = canvas.clientWidth || canvas.parentElement?.clientWidth || 400;
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      dots = computeSignalGrid(width, height, SIGNAL_FIELD_PITCH);
      energy = new Float32Array(dots.length);
      velocity = new Float32Array(dots.length);
      distFromOrigin = new Float32Array(dots.length);

      const origin = resolveOrigin();
      maxRippleRadius = Math.hypot(
        Math.max(origin.x, width - origin.x),
        Math.max(origin.y, height - origin.y),
      );
      for (let i = 0; i < dots.length; i++) {
        const dx = dots[i]!.x - origin.x;
        const dy = dots[i]!.y - origin.y;
        distFromOrigin[i] = Math.hypot(dx, dy);
      }
    };

    const drawStatic = () => {
      ctx.clearRect(0, 0, width, height);
      const baseRgb = dark ? DARK_DOT_RGB : LIGHT_DOT_RGB;
      const baseAlpha = dark ? DARK_BASE_ALPHA : LIGHT_BASE_ALPHA;
      ctx.fillStyle = `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${baseAlpha})`;
      ctx.beginPath();
      const baseRadius = 1.05;
      for (let i = 0; i < dots.length; i++) {
        const dot = dots[i]!;
        ctx.moveTo(dot.x + baseRadius, dot.y);
        ctx.arc(dot.x, dot.y, baseRadius, 0, Math.PI * 2);
      }
      ctx.fill();
    };

    const renderFrame = (now: number) => {
      const dt = lastFrameTime ? Math.min((now - lastFrameTime) / 1000, 0.032) : 0.016;
      lastFrameTime = now;

      const elapsedMount = now - mountTime;
      const rippleActive = !rippleDone && elapsedMount < RIPPLE_DURATION_MS;
      if (!rippleActive) rippleDone = true;

      const pointerWarm = pointerInside && now - lastPointerMove <= IDLE_SLEEP_MS;
      const baseRgb = dark ? DARK_DOT_RGB : LIGHT_DOT_RGB;
      const baseAlpha = dark ? DARK_BASE_ALPHA : LIGHT_BASE_ALPHA;
      const peakAlpha = dark ? 0.68 : 0.56;

      ctx.clearRect(0, 0, width, height);

      // Batch unheated dots into one path for minimal Canvas2D overhead.
      ctx.fillStyle = `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${baseAlpha})`;
      ctx.beginPath();
      const baseRadius = 1.05;
      let maxResidual = 0;

      for (let i = 0; i < dots.length; i++) {
        const dot = dots[i]!;
        let target = 0;
        if (pointerWarm) {
          const dx = dot.x - pointerX;
          const dy = dot.y - pointerY;
          const distSq = dx * dx + dy * dy;
          if (distSq < POINTER_RADIUS * POINTER_RADIUS) {
            const norm = 1 - Math.sqrt(distSq) / POINTER_RADIUS;
            target = norm * norm;
          }
        }

        let e = energy[i]!;
        let v = velocity[i]!;
        if (target > 0 || e > REST_EPSILON || Math.abs(v) > REST_EPSILON) {
          const force = (target - e) * SPRING_STIFFNESS - v * SPRING_DAMPING;
          v += force * dt;
          e += v * dt;
          if (e < 0) {
            e = 0;
            if (v < 0) v = 0;
          }
          if (target === 0 && e < REST_EPSILON && Math.abs(v) < REST_EPSILON) {
            e = 0;
            v = 0;
          } else {
            const residual = Math.max(e, Math.abs(v) * 0.05);
            if (residual > maxResidual) maxResidual = residual;
          }
          energy[i] = e;
          velocity[i] = v;
        }

        const ripple = rippleActive
          ? rippleIntensityAt(distFromOrigin[i]!, elapsedMount, maxRippleRadius) * 0.85
          : 0;
        const heat = Math.min(1, Math.max(e, ripple));

        if (heat < 0.01) {
          ctx.moveTo(dot.x + baseRadius, dot.y);
          ctx.arc(dot.x, dot.y, baseRadius, 0, Math.PI * 2);
        }
      }
      ctx.fill();

      // Draw heated dots individually with `#FF5E00` interpolation and radius lift.
      for (let i = 0; i < dots.length; i++) {
        const ripple = rippleActive
          ? rippleIntensityAt(distFromOrigin[i]!, elapsedMount, maxRippleRadius) * 0.85
          : 0;
        const heat = Math.min(1, Math.max(energy[i]!, ripple));
        if (heat < 0.01) continue;

        const dot = dots[i]!;
        const r = Math.round(baseRgb[0] + (BRAND_RGB[0] - baseRgb[0]) * heat);
        const g = Math.round(baseRgb[1] + (BRAND_RGB[1] - baseRgb[1]) * heat);
        const b = Math.round(baseRgb[2] + (BRAND_RGB[2] - baseRgb[2]) * heat);
        const alpha = baseAlpha + (peakAlpha - baseAlpha) * heat;
        const radius = baseRadius + heat * 1.15;

        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      if (rippleActive || pointerWarm || maxResidual > REST_EPSILON) {
        rafId = requestAnimationFrame(renderFrame);
      } else {
        rafId = 0;
        lastFrameTime = 0;
        drawStatic();
      }
    };

    const wakeLoop = () => {
      if (reduced || rafId !== 0) return;
      lastFrameTime = 0;
      rafId = requestAnimationFrame(renderFrame);
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastFrameTime = 0;
    };

    rebuildGrid();
    if (reduced) {
      drawStatic();
    } else {
      mountTime = performance.now();
      rippleDone = false;
      wakeLoop();
    }

    const parent = canvas.parentElement;
    const onPointerMove = (event: PointerEvent) => {
      if (reduced || !hasFinePointer()) return;
      if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (y > height + POINTER_RADIUS || y < -POINTER_RADIUS) {
        pointerInside = false;
        return;
      }
      pointerX = x;
      pointerY = y;
      pointerInside = true;
      lastPointerMove = performance.now();
      wakeLoop();
    };

    const onPointerLeave = () => {
      pointerInside = false;
    };

    if (parent && !reduced) {
      parent.addEventListener("pointermove", onPointerMove, { passive: true });
      parent.addEventListener("pointerleave", onPointerLeave, { passive: true });
    }

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            rebuildGrid();
            if (rafId === 0) drawStatic();
          })
        : null;
    resizeObserver?.observe(canvas);

    const themeObserver = new MutationObserver(() => {
      const nextDark = isDarkTheme();
      if (nextDark !== dark) {
        dark = nextDark;
        if (rafId === 0) drawStatic();
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const motionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const onMotionChange = (event: MediaQueryListEvent) => {
      reduced = event.matches;
      if (reduced) {
        rippleDone = true;
        pointerInside = false;
        energy.fill(0);
        velocity.fill(0);
        stopLoop();
        drawStatic();
      }
    };
    motionQuery?.addEventListener?.("change", onMotionChange);

    return () => {
      stopLoop();
      if (parent) {
        parent.removeEventListener("pointermove", onPointerMove);
        parent.removeEventListener("pointerleave", onPointerLeave);
      }
      resizeObserver?.disconnect();
      themeObserver.disconnect();
      motionQuery?.removeEventListener?.("change", onMotionChange);
    };
  }, [originY]);

  return <canvas ref={canvasRef} className="signal-field-canvas" aria-hidden="true" />;
}
