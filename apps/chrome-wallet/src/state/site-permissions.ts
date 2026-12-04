/**
 * Permission bookkeeping for connected sites.
 *
 * The daily spending caps on a site's permissions only protect the user
 * if the site can't reset them. Approving a connect for a site that's
 * already connected must keep what the user set, and a site that
 * disconnects itself and connects again must get its caps back. Only
 * the user removing the site in Settings clears them.
 */
import {
  DEFAULT_SITE_PERMISSIONS,
  type ConnectedSite,
  type SitePermissions,
} from "./types";

export type SiteSpendingCaps = Pick<
  SitePermissions,
  "spendingLimitSatsPerDay" | "btcSpendingLimitSatsPerDay"
>;

/**
 * Permissions to store when a connect is approved. Explicitly supplied
 * permissions win; otherwise what's stored for the origin (or the caps
 * kept after the site disconnected itself) is laid over the defaults.
 */
export function permissionsForConnect(opts: {
  supplied?: SitePermissions;
  existing?: ConnectedSite;
  retainedCaps?: SiteSpendingCaps;
}): SitePermissions {
  if (opts.supplied) return { ...opts.supplied };
  return {
    ...DEFAULT_SITE_PERMISSIONS,
    ...definedCaps(opts.retainedCaps),
    ...opts.existing?.permissions,
  };
}

/** The caps set on a site, or undefined when it has none. */
export function spendingCapsOf(site: ConnectedSite | undefined): SiteSpendingCaps | undefined {
  const caps = definedCaps(site?.permissions);
  return Object.keys(caps).length > 0 ? caps : undefined;
}

function definedCaps(source: SiteSpendingCaps | undefined): SiteSpendingCaps {
  const caps: SiteSpendingCaps = {};
  if (source?.spendingLimitSatsPerDay !== undefined) {
    caps.spendingLimitSatsPerDay = source.spendingLimitSatsPerDay;
  }
  if (source?.btcSpendingLimitSatsPerDay !== undefined) {
    caps.btcSpendingLimitSatsPerDay = source.btcSpendingLimitSatsPerDay;
  }
  return caps;
}
