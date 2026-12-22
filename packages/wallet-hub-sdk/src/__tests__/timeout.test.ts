import { describe, it, expect } from "vitest";
import { WalletHubClient, WalletHubError } from "../client.js";
import { isWalletHubTimeoutError, TIMEOUT_ERROR_CODE, WalletHubTimeoutError } from "../index.js";

const BASE = "http://localhost:3001";

function clientWith(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, requestTimeoutMs = 20) {
  return new WalletHubClient({
    baseUrl: BASE,
    requestTimeoutMs,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
}

/** A Hub that never answers: the request ends only when its signal aborts. */
function hangingFetch(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
  });
}

const failWith = (err: unknown) => async (): Promise<Response> => {
  throw err;
};

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

describe("a request the Hub never answers", () => {
  it("rejects with a WalletHubTimeoutError", async () => {
    const err = await rejection(clientWith(hangingFetch).getTurnkeyConfig());

    expect(err).toBeInstanceOf(WalletHubTimeoutError);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(WalletHubError);
    expect(err).toMatchObject({
      name: "WalletHubTimeoutError",
      code: TIMEOUT_ERROR_CODE,
      timeoutMs: 20,
      message: "WalletHub request timed out after 20ms: /turnkey/config",
    });
    expect((err as Error & { cause: Error }).cause.name).toBe("AbortError");
    expect(isWalletHubTimeoutError(err)).toBe(true);
  });

  it("is typed the same when fetchImpl has its own deadline", async () => {
    const client = clientWith(failWith(new DOMException("The operation timed out", "TimeoutError")));
    expect(await rejection(client.getTurnkeyConfig())).toBeInstanceOf(WalletHubTimeoutError);
  });

  it("stays typed when it is the session mint ahead of an enforced call that hangs", async () => {
    const client = clientWith(hangingFetch);
    client.setSessionSigner({ kind: "turnkey", externalUserId: "u", turnkeyResourceId: "r", signChallenge: () => "00" });

    const err = await rejection(client.createSigningRequest({ externalUserId: "u" } as never));
    expect(err).toBeInstanceOf(WalletHubTimeoutError);
  });
});

describe("other failures", () => {
  it("are not reported as timeouts", async () => {
    const offline = clientWith(failWith(new TypeError("Failed to fetch")));
    expect(isWalletHubTimeoutError(await rejection(offline.getTurnkeyConfig()))).toBe(false);

    const broken = clientWith(async () => new Response("boom", { status: 500 }));
    expect(isWalletHubTimeoutError(await rejection(broken.getTurnkeyConfig()))).toBe(false);
  });
});

describe("a timeout the Hub answers with", () => {
  const answering = (status: number, body: string) => clientWith(async () => new Response(body, { status }));

  it("keeps the status and takes the body's code", async () => {
    const body = JSON.stringify({ statusCode: 502, error: "BadGateway", message: "too slow", code: "TIMEOUT" });
    const err = await rejection(answering(502, body).getTurnkeyConfig());

    expect(err).toBeInstanceOf(WalletHubError);
    expect(err).toMatchObject({ status: 502, code: "TIMEOUT" });
    expect(isWalletHubTimeoutError(err)).toBe(true);
  });

  it.each([408, 504])("reads a %i with no JSON body, as a gateway sends it, as a timeout", async (status) => {
    const err = await rejection(answering(status, "<html>Gateway Time-out</html>").getTurnkeyConfig());
    expect(err).toMatchObject({ status, code: "TIMEOUT" });
  });

  it("leaves another body code as it is", async () => {
    const body = JSON.stringify({ code: "OTP_RATE_LIMITED", message: "slow down" });
    const err = await rejection(answering(429, body).getTurnkeyConfig());

    expect(err).toMatchObject({ code: "OTP_RATE_LIMITED" });
    expect(isWalletHubTimeoutError(err)).toBe(false);
  });
});
