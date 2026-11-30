/**
 * The outage banner must not send users to Settings sections that no
 * longer exist. Normal builds reach the indexer through Arch's servers,
 * so there is nothing for the user to configure.
 */
import { describe, expect, it } from "vitest";
import { getBannerContent } from "../ConnectionBanner";
import type { NetworkStatus } from "../../hooks/useApiStatus";

const status = (over: Partial<NetworkStatus>): NetworkStatus =>
  ({ bitcoin: "connected", arch: "connected", api: "connected", ...over }) as NetworkStatus;

describe("getBannerContent", () => {
  it("asks the user to check their connection when Arch servers are unreachable", () => {
    const content = getBannerContent(status({ bitcoin: "disconnected", arch: "disconnected" }), false, false);
    expect(content).toEqual({ title: "Can't reach Arch servers", sub: "Check your connection", variant: "error" });
  });

  it("names the build's indexer config only in a direct-indexer build", () => {
    const content = getBannerContent(status({ bitcoin: "disconnected", arch: "disconnected" }), false, true);
    expect(content?.title).toBe("Indexer unreachable");
    expect(content?.sub).toContain("indexer URL and API key");
  });

  it("never points at Settings or indexer endpoints", () => {
    const cases: Partial<NetworkStatus>[] = [
      { bitcoin: "disconnected", arch: "disconnected" },
      { bitcoin: "disconnected" },
      { arch: "disconnected" },
      { api: "disconnected" },
    ];
    for (const c of cases) {
      for (const direct of [false, true]) {
        const content = getBannerContent(status(c), true, direct);
        expect(content).not.toBeNull();
        expect(content!.sub).not.toMatch(/Settings/);
        expect(content!.sub).not.toMatch(/endpoints/);
      }
    }
  });

  it("shows nothing when everything is up", () => {
    expect(getBannerContent(status({}), true, false)).toBeNull();
  });
});
