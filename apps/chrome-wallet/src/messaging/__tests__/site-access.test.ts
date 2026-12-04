import { describe, expect, it, vi } from "vitest";
import { recheckDeferredSiteAccess, resolveSiteAccess, type SiteAccessDeps } from "../site-access";

function deps(opts: { unlocked: boolean; connected?: boolean; indexed?: boolean | null }): SiteAccessDeps {
  return {
    isUnlocked: vi.fn(async () => opts.unlocked),
    isSiteConnected: vi.fn(async () => opts.connected ?? false),
    isOriginInIndex: vi.fn(async () => (opts.indexed === undefined ? null : opts.indexed)),
  };
}

const ORIGIN = "https://dapp.example";

describe("resolveSiteAccess", () => {
  it("uses connectedSites when unlocked and ignores the index", async () => {
    const connected = deps({ unlocked: true, connected: true, indexed: false });
    expect(await resolveSiteAccess(ORIGIN, connected)).toBe("connected");
    expect(connected.isOriginInIndex).not.toHaveBeenCalled();

    const notConnected = deps({ unlocked: true, connected: false, indexed: true });
    expect(await resolveSiteAccess(ORIGIN, notConnected)).toBe("not-connected");
  });

  it("lets a connected site through while locked, marked for a re-check", async () => {
    expect(await resolveSiteAccess(ORIGIN, deps({ unlocked: false, indexed: true }))).toBe("connected-locked");
  });

  it("refuses a site that isn't in the index while locked", async () => {
    expect(await resolveSiteAccess(ORIGIN, deps({ unlocked: false, indexed: false }))).toBe("not-connected");
  });

  it("refuses while locked when there is no index yet", async () => {
    expect(await resolveSiteAccess(ORIGIN, deps({ unlocked: false, indexed: null }))).toBe("not-connected");
  });
});

describe("recheckDeferredSiteAccess", () => {
  const deferred = { origin: ORIGIN, type: "SIGN_MESSAGE" as const, siteCheckDeferred: true };

  it("passes requests that were checked at intake", async () => {
    const d = deps({ unlocked: true, connected: false });
    expect(await recheckDeferredSiteAccess({ ...deferred, siteCheckDeferred: false }, d)).toBe(true);
    expect(d.isSiteConnected).not.toHaveBeenCalled();
  });

  it("refuses a deferred request once unlocked if the site isn't connected", async () => {
    expect(await recheckDeferredSiteAccess(deferred, deps({ unlocked: true, connected: false }))).toBe(false);
  });

  it("passes a deferred request once unlocked if the site is connected", async () => {
    expect(await recheckDeferredSiteAccess(deferred, deps({ unlocked: true, connected: true }))).toBe(true);
  });

  it("waits for unlock before deciding", async () => {
    const d = deps({ unlocked: false, connected: false });
    expect(await recheckDeferredSiteAccess(deferred, d)).toBe(true);
    expect(d.isSiteConnected).not.toHaveBeenCalled();
  });
});
