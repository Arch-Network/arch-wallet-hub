import {
  type FundingApi,
  FundingError,
  type FundingMethod,
  type FundingResponse,
  PRIME_FUND_MESSAGE,
} from "./funding-types";

/** Prime funding as wallet pages see it. The work happens in the service worker. */
export const funding = new Proxy({} as FundingApi, {
  get: (_, method: FundingMethod) => (...args: unknown[]) => call(method, args),
});

async function call(method: FundingMethod, args: unknown[]): Promise<unknown> {
  const response = (await chrome.runtime
    .sendMessage({ type: PRIME_FUND_MESSAGE, method, args })
    .catch(() => undefined)) as FundingResponse | undefined;
  if (response?.ok) return response.value;
  if (response?.error?.code) throw new FundingError(response.error.code, response.error.details);
  // The worker went away without an answer, perhaps after it had sent.
  throw new FundingError(method === "confirm" ? "outcome_unknown" : "unavailable");
}
