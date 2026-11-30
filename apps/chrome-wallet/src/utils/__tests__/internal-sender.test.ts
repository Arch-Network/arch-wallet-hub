import { describe, expect, it } from "vitest";
import { isInternalUiSenderFor } from "../internal-sender";

const ext = { id: "abcdef", baseUrl: "chrome-extension://abcdef/" };

describe("isInternalUiSenderFor", () => {
  it("accepts our popup and side panel pages", () => {
    expect(isInternalUiSenderFor({ id: "abcdef", url: "chrome-extension://abcdef/popup.html#/approve/1" }, ext)).toBe(true);
    expect(isInternalUiSenderFor({ id: "abcdef", url: "chrome-extension://abcdef/sidepanel.html" }, ext)).toBe(true);
  });

  it("refuses a sender without a URL", () => {
    expect(isInternalUiSenderFor({ id: "abcdef" }, ext)).toBe(false);
    expect(isInternalUiSenderFor({ id: "abcdef", url: "" }, ext)).toBe(false);
  });

  it("refuses our content script (web page URL)", () => {
    expect(isInternalUiSenderFor({ id: "abcdef", url: "https://evil.example/" }, ext)).toBe(false);
  });

  it("refuses other extensions, even with a matching-looking URL", () => {
    expect(isInternalUiSenderFor({ id: "other", url: "chrome-extension://abcdef/popup.html" }, ext)).toBe(false);
    expect(isInternalUiSenderFor({ id: "abcdef", url: "chrome-extension://abcdefg/popup.html" }, ext)).toBe(false);
  });

  it("refuses a missing sender", () => {
    expect(isInternalUiSenderFor(undefined, ext)).toBe(false);
  });
});
