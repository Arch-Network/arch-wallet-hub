import { useLayoutEffect, type RefObject } from "react";
import { useLocation } from "react-router-dom";

/** Screens that show or take secrets, or ask for a signature, appear at once. */
const INSTANT_ROUTES = ["/approve", "/export", "/import", "/add-wallet", "/recover"];

export function settlesOnEntry(pathname: string): boolean {
  return !INSTANT_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

/**
 * Fades and settles `target` when the route changes. Render it inside the
 * routes' Suspense boundary: React re-runs layout effects when a suspended
 * boundary is revealed, so a lazy screen settles when it appears rather
 * than while its spinner shows.
 */
export default function RouteSettle({ target }: { target: RefObject<HTMLElement> }) {
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    if (!settlesOnEntry(pathname)) return;
    if (document.documentElement.dataset.vt) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = target.current?.animate(
      [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
      { duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => animation?.cancel();
  }, [pathname, target]);

  return null;
}
