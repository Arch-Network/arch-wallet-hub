/**
 * Permission bookkeeping for connected sites.
 *
 * The daily spending caps on a site's permissions only protect the user
 * if the site can't reset them. Approving a connect for a site that's
 * already connected must keep what the user set, and a site that is
 * disconnected and connects again must get its caps back. They change
 * only with the wallet password (`setSiteSpendingCaps`).
 */
import {
  DEFAULT_SITE_PERMISSIONS,
  type ConnectedSite,
  type SiteCapabilities,
  type SitePermissions,
  type SiteSpendingCaps,
} from "./types";

/**
 * Permissions to store when a connect is approved. Explicitly supplied
 * ones win over what's stored for the origin, except for the caps, which
 * are always the stored ones (or those kept from before a disconnect).
 */
export function permissionsForConnect(opts: {
  supplied?: SitePermissions;
  existing?: ConnectedSite;
  retainedCaps?: SiteSpendingCaps;
}): SitePermissions {
  return withCaps(
    opts.supplied ?? { ...DEFAULT_SITE_PERMISSIONS, ...opts.existing?.permissions },
    spendingCapsOf(opts.existing) ?? opts.retainedCaps,
  );
}

/** `permissions` with exactly the caps in `caps`. */
export function withCaps(
  permissions: SiteCapabilities & SiteSpendingCaps,
  caps: SiteSpendingCaps | undefined,
): SitePermissions {
  const { spendingLimitSatsPerDay: _arch, btcSpendingLimitSatsPerDay: _btc, ...capabilities } = permissions;
  return { ...capabilities, ...definedCaps(caps) };
}

/** The caps set on a site, or undefined when it has none. */
export function spendingCapsOf(site: ConnectedSite | undefined): SiteSpendingCaps | undefined {
  const caps = definedCaps(site?.permissions);
  return Object.keys(caps).length > 0 ? caps : undefined;
}

function definedCaps(source: SiteSpendingCaps | undefined): SiteSpendingCaps {
  const caps: SiteSpendingCaps = {};
  if (source?.spendingLimitSatsPerDay != null) {
    caps.spendingLimitSatsPerDay = source.spendingLimitSatsPerDay;
  }
  if (source?.btcSpendingLimitSatsPerDay != null) {
    caps.btcSpendingLimitSatsPerDay = source.btcSpendingLimitSatsPerDay;
  }
  return caps;
}
