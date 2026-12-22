import { describe, expect, it } from "vitest";
import { permissionsForConnect, spendingCapsOf } from "../site-permissions";
import { DEFAULT_SITE_PERMISSIONS, type ConnectedSite, type SitePermissions } from "../types";

function site(permissions?: SitePermissions): ConnectedSite {
  return { origin: "https://dapp.example", connectedAt: 1, accountId: "a1", permissions };
}

const capped: SitePermissions = {
  ...DEFAULT_SITE_PERMISSIONS,
  signMessage: true,
  spendingLimitSatsPerDay: 5_000,
  btcSpendingLimitSatsPerDay: 10_000,
};

describe("permissionsForConnect", () => {
  it("uses defaults for a first-time connect", () => {
    expect(permissionsForConnect({})).toEqual(DEFAULT_SITE_PERMISSIONS);
  });

  it("keeps the stored permissions and caps when an already-connected site re-connects", () => {
    expect(permissionsForConnect({ existing: site(capped) })).toEqual(capped);
  });

  it("fills fields missing from legacy stored permissions with defaults", () => {
    const legacy = { readState: false, sendTransfer: false, signPsbt: false, signMessage: false };
    const merged = permissionsForConnect({ existing: site(legacy as SitePermissions) });
    expect(merged).toEqual({ ...DEFAULT_SITE_PERMISSIONS, ...legacy });
  });

  it("restores caps kept from before a disconnect", () => {
    const merged = permissionsForConnect({
      retainedCaps: { spendingLimitSatsPerDay: 5_000 },
    });
    expect(merged).toEqual({ ...DEFAULT_SITE_PERMISSIONS, spendingLimitSatsPerDay: 5_000 });
  });

  it("lets explicitly supplied permissions win, but never changes the caps", () => {
    const supplied: SitePermissions = { ...DEFAULT_SITE_PERMISSIONS, readState: false, spendingLimitSatsPerDay: 1 };
    expect(
      permissionsForConnect({
        supplied,
        existing: site(capped),
        retainedCaps: { btcSpendingLimitSatsPerDay: 9 },
      }),
    ).toEqual({ ...supplied, spendingLimitSatsPerDay: 5_000, btcSpendingLimitSatsPerDay: 10_000 });
    expect(permissionsForConnect({ supplied })).not.toHaveProperty("spendingLimitSatsPerDay");
  });

  it("does not alias the stored object", () => {
    const stored = { ...capped };
    const merged = permissionsForConnect({ existing: site(stored) });
    merged.spendingLimitSatsPerDay = undefined;
    expect(stored.spendingLimitSatsPerDay).toBe(5_000);
  });
});

describe("spendingCapsOf", () => {
  it("returns only the caps", () => {
    expect(spendingCapsOf(site(capped))).toEqual({
      spendingLimitSatsPerDay: 5_000,
      btcSpendingLimitSatsPerDay: 10_000,
    });
  });

  it("keeps a zero cap", () => {
    expect(
      spendingCapsOf(site({ ...DEFAULT_SITE_PERMISSIONS, spendingLimitSatsPerDay: 0 })),
    ).toEqual({ spendingLimitSatsPerDay: 0 });
  });

  it("returns undefined when there are no caps or no site", () => {
    expect(spendingCapsOf(site(DEFAULT_SITE_PERMISSIONS))).toBeUndefined();
    expect(spendingCapsOf(undefined)).toBeUndefined();
  });
});
