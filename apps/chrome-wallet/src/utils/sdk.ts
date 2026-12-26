import { WalletHubClient, WalletHubError, WalletHubTimeoutError } from "@arch-network/wallet-hub-sdk";
import { TIMEOUT_ERROR_CODE } from "./timeout";
import type { ArchNetwork } from "@arch-network/wallet-hub-sdk";
import { walletStore } from "../state/wallet-store";
import type { AppState, NetworkId, WalletAccount } from "../state/types";
import { DEFAULT_HUB_API_KEY, DEFAULT_HUB_BASE_URL, DEFAULT_STATE, isLocalAccount } from "../state/types";
import { invalidateIndexerCache } from "./indexer";
import { readHubToken } from "./hub-session-store";
import { rememberShownError } from "./hub-error";
import { hubRateLimitedFetch, hubRetryAfterMs } from "./hub-rate-limit";
import { deriveArchAccountAddress } from "./arch-address";

let cachedClient: WalletHubClient | null = null;
let cachedBaseUrl: string | null = null;
let cachedApiKey: string | null = null;
let cachedNetwork: string | null = null;

function networkIdToArch(n: NetworkId): ArchNetwork {
  return n === "mainnet" ? "mainnet" : "testnet";
}

/**
 * Refuse to talk to a plaintext-HTTP Hub on mainnet. Devs can override
 * by setting `WXT_ALLOW_INSECURE_HUB=1` in the build env, but this
 * never reaches a published build.
 */
function assertSecureUrl(url: string, network: ArchNetwork): void {
  if (network !== "mainnet") return;
  if (((import.meta as any)?.env?.WXT_ALLOW_INSECURE_HUB as string) === "1") return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid Hub URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Refusing to use a non-HTTPS Hub on mainnet");
  }
}

export async function getClient(): Promise<WalletHubClient> {
  const state = await walletStore.getState();
  const baseUrl = state.hubBaseUrl || DEFAULT_HUB_BASE_URL;
  const apiKey = state.hubApiKey || DEFAULT_HUB_API_KEY || "";
  const network = networkIdToArch(state.network);

  assertSecureUrl(baseUrl, network);

  if (cachedClient && cachedBaseUrl === baseUrl && cachedApiKey === apiKey && cachedNetwork === network) {
    await attachActiveSessionToken(cachedClient, state);
    return cachedClient;
  }

  cachedClient = new WalletHubClient({
    baseUrl,
    network,
    ...(apiKey ? { apiKey } : {}),
    fetchImpl: hubRateLimitedFetch,
  });
  cachedBaseUrl = baseUrl;
  cachedApiKey = apiKey;
  cachedNetwork = network;
  await attachActiveSessionToken(cachedClient, state);
  return cachedClient;
}

/**
 * A new, uncached Hub client for onboarding, recovery and the email
 * session gate. These screens run before (or without) an unlocked
 * wallet, so they can't use getClient. Sends the wallet's network as
 * `x-network`; the SDK otherwise sends testnet. A locked or missing
 * keystore reads as the default network. `state` is what the client
 * was built from, or null when it couldn't be read.
 */
export async function createStandaloneHubClient(
  missingKeyMessage: string,
): Promise<{ client: WalletHubClient; state: AppState | null }> {
  const state = await walletStore.getState().catch(() => null);
  const apiKey = state?.hubApiKey || DEFAULT_HUB_API_KEY || "";
  if (!apiKey) throw new Error(missingKeyMessage);
  const baseUrl = state?.hubBaseUrl || DEFAULT_HUB_BASE_URL;
  const network = networkIdToArch(state?.network ?? DEFAULT_STATE.network);
  assertSecureUrl(baseUrl, network);
  const client = new WalletHubClient({
    baseUrl,
    network,
    apiKey,
  });
  return { client, state };
}

/**
 * Attach the cached per-user Hub session token for the active account
 * (Phase 2a). Read-through from chrome.storage.session so any extension
 * context's client carries the bearer once it's been minted, and so the
 * token survives client-cache invalidation. Clears the token when none
 * is cached (e.g. after lock or expiry) so a stale bearer is never sent.
 */
async function attachActiveSessionToken(
  client: WalletHubClient,
  state: Pick<AppState, "accounts" | "activeAccountId">,
): Promise<void> {
  const account = state.accounts.find((a) => a.id === state.activeAccountId);
  if (!account) {
    client.setSessionToken(undefined);
    return;
  }
  try {
    const token = await readHubToken(await hubUserIdForAccount(account), account.id);
    client.setSessionToken(token ?? undefined);
  } catch {
    client.setSessionToken(undefined);
  }
}

/**
 * Invalidate every cached upstream client (Hub + Indexer). Call after any
 * settings or network change so the next request picks up fresh config.
 */
export function invalidateClientCache(): void {
  cachedClient = null;
  cachedBaseUrl = null;
  cachedApiKey = null;
  cachedNetwork = null;
  invalidateIndexerCache();
}

/**
 * The Wallet Hub external user id is a per-install UUID generated on
 * first launch and persisted to chrome.storage.local. This replaces the
 * previous hardcoded shared string (which made every install share one
 * Hub identity and let installed users enumerate each other's wallets).
 */
export async function getExternalUserId(): Promise<string> {
  return walletStore.getInstallId();
}

/**
 * The Hub user an account signs in as. Passkey, email and linked wallets
 * share the install's user. A seed wallet gets its own, one per address:
 * the Hub only lets a new key join a user that already owns a wallet with
 * that user's session, so sharing would make a seed wallet's sends depend
 * on another wallet being signed in. A Google wallet has its own too: the
 * Hub picks that user by Google account, not by install.
 */
export async function hubUserIdForAccount(account: WalletAccount): Promise<string> {
  if (account.hubUserId) return account.hubUserId;
  const installId = await getExternalUserId();
  return isLocalAccount(account) ? `${installId}:${account.btcAddress}` : installId;
}

/**
 * The HTTP status of a Hub error, or null when the error isn't an HTTP
 * one (e.g. a network/timeout error). The SDK's `WalletHubError` carries
 * it. An error that reached this context as text only has the status the
 * SDK put at the start of its message (`WalletHub error <status>
 * <statusText>: <body>`). Threading the real status lets us tell a
 * session 401 apart from an app-key 401 instead of blindly matching the
 * substring "401" anywhere in a body.
 */
export function walletHubErrorStatus(err: unknown): number | null {
  if (err instanceof WalletHubError) return err.status;
  const message = err instanceof Error ? err.message : String(err ?? "");
  const m = message.match(/WalletHub error (\d{3})\b/);
  return m ? Number(m[1]) : null;
}

/**
 * True when a 401 was caused by a missing/expired/invalid per-user
 * SESSION token (the Hub's `plugins/sessionAuth.ts` messages) or by a
 * failed session-token mint (the `/auth/session*` InvalidSignature
 * rejections). The fix is to re-unlock / reconnect the wallet, NOT to
 * touch the Hub URL/key.
 */
export function isWalletHubSessionError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const lower = message.toLowerCase();
  const is401 = walletHubErrorStatus(err) === 401;
  return (
    is401 &&
    (lower.includes("session bearer") ||
      lower.includes("session token") ||
      lower.includes("expired session") ||
      // Mint rejections from /auth/session and /auth/session/external:
      // "Challenge signature did not verify against any Turnkey resource"
      // / "BIP-322 signature did not verify against the linked wallet".
      // These come from a stale/raced signing session, not a bad API key.
      lower.includes("signature did not verify"))
  );
}

/**
 * True when a 401 was caused by the app API key being wrong/revoked
 * (fix: Hub URL/key in Settings). Deliberately excludes session errors
 * so a session expiry never triggers an app-key reset, and matches only
 * the appAuth plugin's known rejection bodies -- a bare 401 (or a "401"
 * substring in an unrelated message, e.g. an amount in sats) must NOT
 * be treated as an app-key failure. Misclassifying here is expensive:
 * callers reset the Hub config and the UI sends users into Settings.
 */
export function isWalletHubAuthError(err: unknown): boolean {
  if (isWalletHubSessionError(err)) return false;
  const message = err instanceof Error ? err.message : String(err ?? "");
  const lower = message.toLowerCase();
  if (lower.includes("invalid api key")) return true;
  if (walletHubErrorStatus(err) !== 401) return false;
  return (
    lower.includes("missing api key") ||
    lower.includes("api key revoked") ||
    lower.includes("app disabled") ||
    lower.includes("missing app authentication")
  );
}

/**
 * True when the Hub refused to attach a new wallet because this
 * install's Hub user already owns one and the request carried no
 * session (`requireSessionForExistingUser` in the Hub's
 * `plugins/sessionAuth.ts`). During first-time onboarding that means
 * the server holds a wallet this device no longer has locally: a reset
 * by an older build, or a create the client gave up on while the
 * server finished it. Recovery by email is the way back.
 */
export function isExistingHubUserWithoutSessionError(err: unknown): boolean {
  return (
    err instanceof WalletHubError &&
    err.status === 401 &&
    err.message.toLowerCase().includes("missing or malformed session bearer")
  );
}

export function isWalletHubUnknownResourceError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const is404 = err instanceof WalletHubError ? err.status === 404 : message.includes("404");
  return is404 && message.toLowerCase().includes("unknown resourceid");
}

export async function resetHubConfigToDefaults(): Promise<void> {
  await walletStore.setHubConfig(DEFAULT_HUB_BASE_URL, DEFAULT_HUB_API_KEY);
  invalidateClientCache();
}

export function formatWalletHubError(err: unknown, fallback = "Wallet Hub request failed"): string {
  const shown = walletHubErrorText(err, fallback);
  // The wording below drops the Hub's own; keep its request id findable.
  rememberShownError(shown, err);
  return shown;
}

function walletHubErrorText(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : String(err ?? "");

  const retryAfterMs = hubRetryAfterMs(err);
  if (retryAfterMs !== null) {
    return `Wallet Hub is busy. Try again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s.`;
  }

  if (isWalletHubSessionError(err)) {
    return "Your Wallet Hub session expired or is missing. Re-unlock your wallet (for a linked external wallet, reconnect the source wallet) and try again.";
  }

  if (isWalletHubAuthError(err)) {
    return "Wallet Hub rejected the API key. Open Wallet Hub API in Settings and enter the current Hub URL and API key.";
  }

  if (isWalletHubUnknownResourceError(err)) {
    return "Wallet Hub does not recognize this wallet yet. Reload the extension and try again; passkey wallets will be registered with the current Hub automatically.";
  }

  if (err instanceof WalletHubTimeoutError || (err instanceof WalletHubError && err.code === TIMEOUT_ERROR_CODE)) {
    return "Wallet Hub didn't respond in time. If you were sending, check your activity before trying again.";
  }

  const jsonMatch = message.match(/\{.*\}$/s);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed?.message === "string") return parsed.message;
      if (typeof parsed?.error === "string") return parsed.error;
    } catch {
      /* fall through to the original message */
    }
  }

  return message || fallback;
}

export { deriveArchAccountAddress };
