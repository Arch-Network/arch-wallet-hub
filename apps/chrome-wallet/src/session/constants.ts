import { MAX_AUTO_LOCK_MINUTES } from "../state/auto-lock";

/**
 * Turnkey public API base URL. The IndexedDB stamper signs every
 * request that goes to this host with the per-device session API
 * key, so we never need to put a long-lived secret on the Hub.
 */
export const TURNKEY_API_BASE_URL = "https://api.turnkey.com";

/**
 * Floor for any session TTL. autoLockMinutes can be set lower by
 * advanced users, but anything under 60s makes the session
 * effectively unusable (a single sign + a UI confirmation can
 * easily eat that window). We clamp here in one place so the
 * bootstrap helpers and the lifecycle wiring agree.
 */
export const MIN_SESSION_TTL_SECONDS = 60;

/**
 * Ceiling for a session TTL: the longest auto-lock choice, so a session
 * can last as long as the wallet stays unlocked. Turnkey accepts larger
 * values. The Hub refuses an email session longer than its own
 * MAX_SESSION_TTL_SECONDS (recoveryEmailV2.ts), so raise that one first.
 *
 * The 2026-05 hardening pass capped this at 1h for everyone. Since
 * 2026-12 the auto-lock setting decides: 1h by default, longer only
 * where the user picked longer.
 */
export const MAX_SESSION_TTL_SECONDS = MAX_AUTO_LOCK_MINUTES * 60;

/**
 * WebAuthn relying-party id for passkeys.
 *
 * Production ceremonies run on https://wallet.arch.network (see
 * `passkey-hosted.ts`) so iCloud Keychain and 1Password can answer.
 * `effectivePasskeyRpId()` is the dev / extension-page fallback.
 *
 * In production this is `wallet.arch.network`. In dev it is
 * `localhost`. The choice is driven by `import.meta.env.MODE`.
 */
const PASSKEY_RP_ID_PROD = "wallet.arch.network";
const PASSKEY_RP_ID_DEV = "localhost";
const isProdBuild =
  ((import.meta as any)?.env?.MODE as string | undefined) === "production";
export const PASSKEY_RP_ID = isProdBuild ? PASSKEY_RP_ID_PROD : PASSKEY_RP_ID_DEV;

/**
 * Slack window: when a stored session is within this many seconds
 * of expiry we treat it as already expired so we don't serve a
 * client that will fail mid-operation.
 */
export const SESSION_EXPIRY_SLACK_SECONDS = 30;
