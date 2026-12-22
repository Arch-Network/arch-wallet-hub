/** Requests to the Arch Prime bridges, from the service worker only. */
import { FundingError } from "./funding-types";
import { ARCH_PRIME_API_BASE_URL } from "./types";

const TIMEOUT_MS = 15_000;

export interface BridgeRequest {
  /** Sent as JSON with POST. Without it the request is a GET. */
  body?: unknown;
  token?: string;
  timeoutMs?: number;
}

export interface BridgeReply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/** Any HTTP answer from `/api` + `path`. Throws only when there was none. */
export async function bridgeFetch(path: string, { body, token, timeoutMs = TIMEOUT_MS }: BridgeRequest = {}): Promise<BridgeReply> {
  const res = await fetch(`${ARCH_PRIME_API_BASE_URL}/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** The error codes in a bridge answer: `error` is a string or an object, and `diagnostic` is optional. */
export function errorCodes({ body }: BridgeReply): string[] {
  return [body?.diagnostic?.code, body?.error?.code, body?.error, body?.code].filter(
    (code): code is string => typeof code === "string",
  );
}

/** What a failed answer means to the user. The bridge's own text is never shown. */
export function replyError(reply: BridgeReply): FundingError {
  const codes = errorCodes(reply);
  const details = reply.body?.diagnostic?.details;
  if (reply.status === 451 || codes.includes("region_restricted")) return new FundingError("region_restricted");
  if (codes.includes("withdrawal_amount_outside_limits")) {
    return new FundingError("amount_outside_limits", digits({ minimum_exclusive_sats: details?.minimum_exclusive_sats }));
  }
  if (codes.includes("insufficient_token_balance")) {
    return new FundingError("insufficient_balance", digits({ available_units: details?.available_units }));
  }
  return new FundingError(reply.status >= 500 || reply.status === 429 ? "unavailable" : "rejected");
}

function digits(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values)
      .map(([key, value]) => [key, String(value)] as const)
      .filter(([, value]) => /^\d{1,20}$/.test(value)),
  );
}

/** The JSON of a 2xx answer, else a `FundingError`. */
export async function bridgeJson(path: string, request?: BridgeRequest): Promise<BridgeReply["body"]> {
  const reply = await bridgeFetch(path, request).catch(() => {
    throw new FundingError("unavailable");
  });
  if (reply.status < 200 || reply.status >= 300) throw replyError(reply);
  return requireThat(reply.body !== null && typeof reply.body === "object", reply.body);
}

/** `value` if `ok`, else the answer isn't one the wallet understands well enough to act on. */
export function requireThat<T>(ok: boolean, value: T): T {
  if (!ok) throw new FundingError("unverified_response");
  return value;
}

/** A whole number of base units that a double holds exactly. */
export function requireSats(value: unknown): number {
  const text = String(value);
  return requireThat(/^\d{1,16}$/.test(text) && Number.isSafeInteger(Number(text)), Number(text));
}
