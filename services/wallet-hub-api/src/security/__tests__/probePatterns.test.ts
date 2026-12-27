import { describe, expect, it } from "vitest";
import { findProbePatterns, firstProbePattern } from "../probePatterns.js";

describe("findProbePatterns", () => {
  it("matches the tokens used in Wallet Hub probes", () => {
    expect(findProbePatterns("x'; SELECT pg_sleep(3)--")).toEqual(["pg_sleep"]);
    expect(findProbePatterns("{{7*7}}${7*7}<%=7*7%>")).toEqual(["{{7*7}}", "${", "<%="]);
    expect(findProbePatterns("/v1/../../etc/passwd")).toEqual(["../"]);
  });

  it("ignores ordinary app names and paths", () => {
    expect(findProbePatterns("Arch Wallet")).toEqual([]);
    expect(findProbePatterns("/v1/health")).toEqual([]);
    expect(firstProbePattern("pentest-b96020db")).toBeUndefined();
  });
});
