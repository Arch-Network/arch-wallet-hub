import { flushSync } from "react-dom";

/**
 * Routes where view transitions must never run (secrets, recovery, signing,
 * or transaction review). Kept broader than RouteSettle's list as defense in depth.
 */
export const INSTANT_ROUTES = [
  "/approve",
  "/export",
  "/import",
  "/add-wallet",
  "/recover",
  "/send",
  "/send-rune",
  "/send-inscription",
  "/onboarding",
] as const;

export type ViewTransitionKind = "unlock" | "collectible" | "token" | "swap-flip";

interface ViewTransitionLike {
  finished: Promise<void>;
  ready?: Promise<void>;
  updateCallbackDone?: Promise<void>;
  skipTransition?: () => void;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void | Promise<void>) => ViewTransitionLike;
};

export interface ViewTransitionOptions {
  /** Scopes CSS `view-transition-name` rules via `html[data-vt="..."]`. */
  type?: ViewTransitionKind;
  /** Route being navigated away from (defaults to current hash pathname). */
  from?: string | null;
  /** Route being navigated to (defaults to current hash pathname). */
  to?: string | null;
  /** Wrap the update callback in React `flushSync` so the new snapshot sees committed DOM. */
  flush?: boolean;
  /** Injectable document for testing. */
  doc?: Document | null;
  /** Injectable window for testing. */
  win?: Window | null;
}

export interface ViewTransitionResult {
  usedTransition: boolean;
  finished: Promise<void>;
}

/** Normalize a raw route string (possibly hash-prefixed or carrying query params) to a pathname. */
export function normalizeRoutePath(raw: string | null | undefined): string {
  if (!raw) return "/";
  let path = raw.trim();
  if (path.startsWith("#")) path = path.slice(1);
  const queryIdx = path.indexOf("?");
  if (queryIdx !== -1) path = path.slice(0, queryIdx);
  const hashIdx = path.indexOf("#");
  if (hashIdx !== -1) path = path.slice(0, hashIdx);
  if (!path.startsWith("/")) path = `/${path}`;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path.toLowerCase();
}

/** True when `path` is a security-critical route that must appear immediately with zero transition. */
export function isInstantRoute(path: string | null | undefined): boolean {
  if (!path) return false;
  const normalized = normalizeRoutePath(path);
  return INSTANT_ROUTES.some(
    (route) => normalized === route || normalized.startsWith(`${route}/`),
  );
}

/** Read the current HashRouter pathname from `location.hash`. */
export function currentHashPathname(win?: Window | null): string {
  const target = win ?? (typeof window !== "undefined" ? window : null);
  if (!target?.location) return "/";
  return normalizeRoutePath(target.location.hash || "/");
}

function prefersReducedMotion(win?: Window | null): boolean {
  const target = win ?? (typeof window !== "undefined" ? window : null);
  if (!target || typeof target.matchMedia !== "function") return false;
  return target.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Defense-in-depth DOM check: never start a view transition while an approval
 * shell, blind-sign warning, recovery phrase grid, or key export form is mounted.
 */
export function hasActiveSecuritySurface(doc?: Document | null): boolean {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
  if (!target || typeof target.querySelector !== "function") return false;
  return Boolean(
    target.querySelector(
      '.approve-shell, .blind-sign-warning, .recovery-phrase-grid, [role="group"][aria-label="Recovery phrase"]',
    ),
  );
}

/** Whether a view transition is allowed for the given route pair and environment. */
export function canUseViewTransition(options: ViewTransitionOptions = {}): boolean {
  const doc = (options.doc ?? (typeof document !== "undefined" ? document : null)) as
    | DocumentWithViewTransition
    | null;
  const win = options.win ?? (typeof window !== "undefined" ? window : null);

  if (!doc || typeof doc.startViewTransition !== "function") return false;
  if (prefersReducedMotion(win)) return false;

  const activeRoute = currentHashPathname(win);
  if (isInstantRoute(activeRoute)) return false;
  if (options.from && isInstantRoute(options.from)) return false;
  if (options.to && isInstantRoute(options.to)) return false;
  if (hasActiveSecuritySurface(doc)) return false;

  return true;
}

let activeTransitionSeq = 0;

/**
 * Run a DOM/React state transition wrapped in `document.startViewTransition`
 * when supported and permitted, falling back synchronously otherwise.
 */
export function runViewTransition(
  update: () => void,
  options: ViewTransitionOptions = {},
): ViewTransitionResult {
  const doc = (options.doc ?? (typeof document !== "undefined" ? document : null)) as
    | DocumentWithViewTransition
    | null;

  if (!canUseViewTransition(options) || !doc?.startViewTransition) {
    update();
    return { usedTransition: false, finished: Promise.resolve() };
  }

  const seq = ++activeTransitionSeq;
  const root = doc.documentElement;
  if (options.type && root) {
    root.dataset.vt = options.type;
  }

  const cleanup = () => {
    if (root && activeTransitionSeq === seq && options.type) {
      delete root.dataset.vt;
    }
  };

  const commit = () => {
    if (options.flush === false) {
      update();
      return;
    }
    try {
      flushSync(update);
    } catch {
      // flushSync throws if called inside an already-active lifecycle or effect.
      update();
    }
  };

  try {
    const transition = doc.startViewTransition(commit);
    // A newer transition skips this one, rejecting any of these promises with
    // AbortError. Each needs a handler or it surfaces as an unhandled rejection.
    const ignoreSkipped = () => {};
    transition.ready?.catch(ignoreSkipped);
    transition.updateCallbackDone?.catch(ignoreSkipped);
    const finished = Promise.resolve(transition.finished)
      .catch(ignoreSkipped)
      .finally(cleanup);
    return { usedTransition: true, finished };
  } catch {
    cleanup();
    update();
    return { usedTransition: false, finished: Promise.resolve() };
  }
}

/** Coordinates the active token row mint across Dashboard/TokenList <-> TokenDetail morphs. */
let activeTokenMorphMint: string | null = null;

export function setActiveTokenMorphMint(mint: string | null): void {
  activeTokenMorphMint = mint;
}

export function getActiveTokenMorphMint(): string | null {
  return activeTokenMorphMint;
}
