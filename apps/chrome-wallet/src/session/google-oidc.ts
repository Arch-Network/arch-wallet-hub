/**
 * Google's id token for a Turnkey session key, by the OpenID Connect
 * implicit flow in a window Chrome opens (`chrome.identity`).
 *
 * The token goes to the Hub and nowhere else. It is never logged, stored
 * or read here: the Hub verifies it and says who the person is. Error
 * messages must not carry the callback URL, whose fragment holds it.
 */

/**
 * Arch Prime's Google web client id. The wallet has to use the same one:
 * Turnkey knows a person by issuer, subject AND audience, so another id
 * would give the same person a second wallet. Public; there is no secret.
 */
export const GOOGLE_CLIENT_ID = "539309018243-0v5ne7a4af4dgh415c3fgt9nj93jlc2j.apps.googleusercontent.com";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export type GoogleRefusal =
  /** The person closed the window, or Google showed an error page and they closed that. */
  | "closed"
  /** The person said no on Google's page. */
  | "denied"
  /** The page could not be loaded. */
  | "offline"
  /** This browser has no `chrome.identity`. */
  | "unsupported"
  /** Google answered with something else, or with an answer to another request. */
  | "error";

export class GoogleSignInRefused extends Error {
  constructor(readonly reason: GoogleRefusal) {
    super(`Google sign-in stopped: ${reason}`);
    this.name = "GoogleSignInRefused";
  }
}

/** Turnkey's rule for the token's `nonce`: SHA-256 of the compressed key's lowercase hex, hashed as text. */
export async function oauthNonce(publicKeyHex: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(publicKeyHex.toLowerCase()));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function googleAuthUrl(params: {
  redirectUri: string;
  nonce: string;
  state: string;
  /** Email of the account to preselect. */
  loginHint?: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "id_token");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("state", params.state);
  url.searchParams.set("prompt", "select_account");
  if (params.loginHint) url.searchParams.set("login_hint", params.loginHint);
  return url.toString();
}

/** The id token in Google's answer, or a `GoogleSignInRefused` when it isn't an answer to this request. */
export function idTokenFromCallback(callbackUrl: string, expected: { redirectUri: string; state: string }): string {
  let url: URL;
  try {
    url = new URL(callbackUrl);
  } catch {
    throw new GoogleSignInRefused("error");
  }
  if (`${url.origin}${url.pathname}` !== expected.redirectUri) throw new GoogleSignInRefused("error");
  const answer = new URLSearchParams(url.hash.slice(1));
  if (answer.get("state") !== expected.state) throw new GoogleSignInRefused("error");
  const error = answer.get("error");
  if (error !== null) throw new GoogleSignInRefused(error === "access_denied" ? "denied" : "error");
  const idToken = answer.get("id_token");
  if (!idToken) throw new GoogleSignInRefused("error");
  return idToken;
}

/** Chrome reports a closed window and a page that didn't load only as text. */
function refusalFrom(err: unknown): GoogleRefusal {
  const message = err instanceof Error ? err.message : String(err);
  if (/could not be loaded/i.test(message)) return "offline";
  if (/did not approve|cancell?ed|closed/i.test(message)) return "closed";
  return "error";
}

/** Open Google's sign-in and resolve with an id token bound to `publicKeyHex`. */
export async function requestGoogleIdToken(params: { publicKeyHex: string; loginHint?: string }): Promise<string> {
  const identity = typeof chrome === "undefined" ? undefined : chrome.identity;
  if (!identity?.launchWebAuthFlow || !identity.getRedirectURL) throw new GoogleSignInRefused("unsupported");
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new GoogleSignInRefused("offline");

  const redirectUri = identity.getRedirectURL();
  const state = crypto.randomUUID();
  const url = googleAuthUrl({
    redirectUri,
    nonce: await oauthNonce(params.publicKeyHex),
    state,
    loginHint: params.loginHint,
  });

  let callbackUrl: string | undefined;
  try {
    callbackUrl = await identity.launchWebAuthFlow({ url, interactive: true });
  } catch (err) {
    throw new GoogleSignInRefused(refusalFrom(err));
  }
  if (!callbackUrl) throw new GoogleSignInRefused("closed");
  return idTokenFromCallback(callbackUrl, { redirectUri, state });
}
