import { describe, it, expect } from "vitest";
import { isEmptyResultError, loadFailureMessage } from "../load-failure";
import { HubIndexerError } from "../hub-error";

describe("isEmptyResultError", () => {
  it("treats an indexer 404 as an empty result", () => {
    expect(isEmptyResultError(new HubIndexerError("gone", { status: 502, upstreamStatus: 404 }))).toBe(true);
  });

  it("treats network, server, auth and rate-limit failures as errors", () => {
    expect(isEmptyResultError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isEmptyResultError(new HubIndexerError("bad gateway", { status: 502, upstreamStatus: 500 }))).toBe(false);
    expect(isEmptyResultError(new HubIndexerError("unauthorized", { status: 401 }))).toBe(false);
    expect(isEmptyResultError(new HubIndexerError("slow down", { status: 429 }))).toBe(false);
  });
});

describe("loadFailureMessage", () => {
  it("names a rate limit", () => {
    expect(loadFailureMessage(new HubIndexerError("x", { status: 429 }), "your tokens")).toMatch(/Too many requests/);
  });

  it("gives a generic retry message otherwise", () => {
    expect(loadFailureMessage(new TypeError("Failed to fetch"), "your tokens")).toBe(
      "Couldn't load your tokens. Check your connection and try again.",
    );
  });
});
