import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_CLIENT_ID,
  GoogleSignInRefused,
  idTokenFromCallback,
  oauthNonce,
  requestGoogleIdToken,
} from "../google-oidc";

const REDIRECT = "https://gkkpjeinjoglmlngnjaehlkkepehjkei.chromiumapp.org/";
const KEY = `02${"ab".repeat(32)}`;
const TOKEN = "header.payload.signature";

/** Chrome's identity API, answering with whatever `answer` makes of the request URL. */
function stubIdentity(answer: (request: URL) => string | undefined | Promise<string | undefined>) {
  const launch = vi.fn(async (details: { url: string; interactive: boolean }) => answer(new URL(details.url)));
  vi.stubGlobal("chrome", { identity: { getRedirectURL: () => REDIRECT, launchWebAuthFlow: launch } });
  return launch;
}

const refusal = (reason: string) => expect.objectContaining({ name: "GoogleSignInRefused", reason });

afterEach(() => vi.unstubAllGlobals());

describe("oauthNonce", () => {
  it("hashes the lowercase hex as text, as the Hub and Turnkey do", async () => {
    // sha256("02" + "ab" * 32), worked out with `printf | sha256sum`.
    expect(await oauthNonce(KEY)).toBe("679395abecdee72c2efddee5b8ea574dd2f462516fbeba3ee5e13f052051b7ae");
    expect(await oauthNonce(KEY.toUpperCase())).toBe("679395abecdee72c2efddee5b8ea574dd2f462516fbeba3ee5e13f052051b7ae");
  });
});

describe("requestGoogleIdToken", () => {
  it("asks Google for a token bound to the key and returns it", async () => {
    const launch = stubIdentity((request) => `${REDIRECT}#state=${request.searchParams.get("state")}&id_token=${TOKEN}`);

    expect(await requestGoogleIdToken({ publicKeyHex: KEY, loginHint: "ada@example.com" })).toBe(TOKEN);

    const { url, interactive } = launch.mock.calls[0]![0];
    expect(interactive).toBe(true);
    const request = new URL(url);
    expect(request.origin + request.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(request.searchParams)).toEqual({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: "id_token",
      scope: "openid email profile",
      nonce: await oauthNonce(KEY),
      state: expect.stringMatching(/^[0-9a-f-]{36}$/),
      prompt: "select_account",
      login_hint: "ada@example.com",
    });
  });

  it("uses a new state each time", async () => {
    const launch = stubIdentity((request) => `${REDIRECT}#state=${request.searchParams.get("state")}&id_token=${TOKEN}`);
    await requestGoogleIdToken({ publicKeyHex: KEY });
    await requestGoogleIdToken({ publicKeyHex: KEY });
    const states = launch.mock.calls.map(([d]) => new URL(d.url).searchParams.get("state"));
    expect(new Set(states).size).toBe(2);
  });

  it.each([
    ["The user did not approve access.", "closed"],
    ["Authorization page could not be loaded.", "offline"],
    ["Something new.", "error"],
  ])("reads Chrome's %j as %s", async (message, reason) => {
    stubIdentity(() => Promise.reject(new Error(message)));
    await expect(requestGoogleIdToken({ publicKeyHex: KEY })).rejects.toEqual(refusal(reason));
  });

  it("does not open a window while offline", async () => {
    const launch = stubIdentity(() => undefined);
    vi.stubGlobal("navigator", { onLine: false });
    await expect(requestGoogleIdToken({ publicKeyHex: KEY })).rejects.toEqual(refusal("offline"));
    expect(launch).not.toHaveBeenCalled();
  });

  it("says so when the browser has no identity API", async () => {
    vi.stubGlobal("chrome", {});
    await expect(requestGoogleIdToken({ publicKeyHex: KEY })).rejects.toEqual(refusal("unsupported"));
  });
});

describe("idTokenFromCallback", () => {
  const expected = { redirectUri: REDIRECT, state: "s1" };

  it.each([
    ["another request's state", `${REDIRECT}#state=s2&id_token=${TOKEN}`, "error"],
    ["no state", `${REDIRECT}#id_token=${TOKEN}`, "error"],
    ["another address", `https://evil.example/#state=s1&id_token=${TOKEN}`, "error"],
    ["another path", `${REDIRECT}other#state=s1&id_token=${TOKEN}`, "error"],
    ["no token", `${REDIRECT}#state=s1`, "error"],
    ["not a URL", "nonsense", "error"],
    ["a refusal for another request", `${REDIRECT}#state=s2&error=access_denied`, "error"],
    ["a refusal by the person", `${REDIRECT}#state=s1&error=access_denied`, "denied"],
    ["another Google error", `${REDIRECT}#state=s1&error=server_error`, "error"],
  ])("refuses an answer with %s", (_name, url, reason) => {
    let thrown: unknown;
    try {
      idTokenFromCallback(url, expected);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(GoogleSignInRefused);
    expect(thrown).toEqual(refusal(reason));
    expect(String((thrown as Error).message)).not.toContain(TOKEN);
  });
});
