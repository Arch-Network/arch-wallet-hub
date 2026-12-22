// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INSTANT_ROUTES,
  canUseViewTransition,
  isInstantRoute,
  normalizeRoutePath,
  runViewTransition,
} from "../viewTransition";

function makeFakeWindow(options: { hash?: string; reducedMotion?: boolean } = {}): Window {
  const { hash = "#/dashboard", reducedMotion = false } = options;
  return {
    location: { hash } as Location,
    matchMedia: (query: string) =>
      ({
        matches: query.includes("reduce") ? reducedMotion : !reducedMotion,
      }) as MediaQueryList,
  } as unknown as Window;
}

describe("viewTransition route classification", () => {
  it("normalizes hash prefixes, query strings, casing, and trailing slashes", () => {
    expect(normalizeRoutePath("#/Approve/req-1?foo=1")).toBe("/approve/req-1");
    expect(normalizeRoutePath("/export?material=seed")).toBe("/export");
    expect(normalizeRoutePath("/dashboard/")).toBe("/dashboard");
    expect(normalizeRoutePath("")).toBe("/");
  });

  it("identifies all INSTANT_ROUTES and nested paths as security-critical", () => {
    for (const route of INSTANT_ROUTES) {
      expect(isInstantRoute(route)).toBe(true);
      expect(isInstantRoute(`${route}/nested`)).toBe(true);
      expect(isInstantRoute(`#${route}?material=seed`)).toBe(true);
    }
    expect(isInstantRoute("/approve/blind-123")).toBe(true);
    expect(isInstantRoute("/send")).toBe(true);
    expect(isInstantRoute("/recover")).toBe(true);
    expect(isInstantRoute("/import")).toBe(true);
    expect(isInstantRoute("/export")).toBe(true);
  });

  it("permits standard wallet routes", () => {
    for (const route of ["/dashboard", "/history", "/collectibles", "/tokens", "/tokens/abc", "/swap", "/settings"]) {
      expect(isInstantRoute(route)).toBe(false);
    }
  });
});

describe("runViewTransition", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    delete document.documentElement.dataset.vt;
    delete (document as any).startViewTransition;
  });

  it("falls back synchronously when document.startViewTransition is unavailable", async () => {
    const win = makeFakeWindow();
    const update = vi.fn();
    const res = runViewTransition(update, { type: "swap-flip", from: "/swap", to: "/swap", doc: document, win });
    expect(res.usedTransition).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    await res.finished;
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });

  it("wraps state updates in document.startViewTransition and cleans up data-vt", async () => {
    let resolveFinished!: () => void;
    const finished = new Promise<void>((r) => {
      resolveFinished = r;
    });
    const startSpy = vi.fn((cb: () => void) => {
      expect(document.documentElement.dataset.vt).toBe("collectible");
      cb();
      return { finished };
    });
    (document as any).startViewTransition = startSpy;

    const win = makeFakeWindow({ hash: "#/collectibles" });
    const update = vi.fn();
    const res = runViewTransition(update, {
      type: "collectible",
      from: "/collectibles",
      to: "/collectibles",
      flush: false,
      doc: document,
      win,
    });

    expect(res.usedTransition).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.vt).toBe("collectible");

    resolveFinished();
    await res.finished;
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });

  it("bypasses view transitions when prefers-reduced-motion: reduce is active", () => {
    const startSpy = vi.fn();
    (document as any).startViewTransition = startSpy;
    const win = makeFakeWindow({ hash: "#/dashboard", reducedMotion: true });

    expect(canUseViewTransition({ from: "/dashboard", to: "/tokens/abc", doc: document, win })).toBe(false);
    const update = vi.fn();
    const res = runViewTransition(update, { type: "token", from: "/dashboard", to: "/tokens/abc", doc: document, win });
    expect(res.usedTransition).toBe(false);
    expect(startSpy).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("bypasses view transitions when navigating to or from any security-critical route", () => {
    const startSpy = vi.fn();
    (document as any).startViewTransition = startSpy;

    const cases: Array<{ hash: string; from?: string; to?: string }> = [
      { hash: "#/dashboard", from: "/dashboard", to: "/approve/req-1" },
      { hash: "#/approve/req-1", from: "/approve/req-1", to: "/dashboard" },
      { hash: "#/dashboard", from: "/dashboard", to: "/export" },
      { hash: "#/dashboard", from: "/dashboard", to: "/import" },
      { hash: "#/dashboard", from: "/dashboard", to: "/recover" },
      { hash: "#/dashboard", from: "/dashboard", to: "/add-wallet" },
      { hash: "#/dashboard", from: "/dashboard", to: "/send" },
      { hash: "#/export?material=seed", from: "/unlock", to: "/dashboard" },
    ];

    for (const c of cases) {
      const win = makeFakeWindow({ hash: c.hash });
      const update = vi.fn();
      const res = runViewTransition(update, { type: "unlock", from: c.from, to: c.to, doc: document, win });
      expect(res.usedTransition).toBe(false);
      expect(update).toHaveBeenCalledTimes(1);
    }
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("bypasses view transitions when a security surface is mounted in the DOM", () => {
    const startSpy = vi.fn();
    (document as any).startViewTransition = startSpy;
    const win = makeFakeWindow({ hash: "#/settings" });

    for (const html of [
      '<div class="approve-shell"></div>',
      '<div class="blind-sign-warning"></div>',
      '<div class="recovery-phrase-grid"></div>',
      '<div role="group" aria-label="Recovery phrase"></div>',
    ]) {
      document.body.innerHTML = html;
      const update = vi.fn();
      const res = runViewTransition(update, { type: "token", from: "/settings", to: "/dashboard", doc: document, win });
      expect(res.usedTransition).toBe(false);
      expect(update).toHaveBeenCalledTimes(1);
    }
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("swallows AbortError from every transition promise when a transition is skipped", async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", record);
    const skipped = () => Promise.reject(new DOMException("Transition was skipped", "AbortError"));
    (document as any).startViewTransition = (cb: () => void) => {
      cb();
      return { ready: skipped(), updateCallbackDone: skipped(), finished: skipped() };
    };

    const res = runViewTransition(vi.fn(), {
      type: "unlock",
      flush: false,
      doc: document,
      win: makeFakeWindow({ hash: "#/unlock" }),
    });
    await expect(res.finished).resolves.toBeUndefined();
    // Node reports unhandled rejections after the microtask queue drains.
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", record);

    expect(res.usedTransition).toBe(true);
    expect(unhandled).toEqual([]);
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });

  it("falls back cleanly if document.startViewTransition throws", () => {
    (document as any).startViewTransition = () => {
      throw new Error("Skipped");
    };
    const win = makeFakeWindow({ hash: "#/swap" });
    const update = vi.fn();
    const res = runViewTransition(update, { type: "swap-flip", from: "/swap", to: "/swap", doc: document, win });
    expect(res.usedTransition).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });
});
