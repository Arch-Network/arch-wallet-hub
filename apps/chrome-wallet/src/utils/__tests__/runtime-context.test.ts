import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isInStandalonePopupWindow,
  openWalletPopup,
  reopenForExternalSigning,
} from "../runtime-context";

function stubChrome(currentTab: unknown) {
  const create = vi.fn().mockResolvedValue({});
  vi.stubGlobal("chrome", {
    tabs: { getCurrent: vi.fn().mockResolvedValue(currentTab), create },
    runtime: { getURL: (path: string) => `chrome-extension://id${path}` },
  });
  return create;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isInStandalonePopupWindow", () => {
  it("treats a Brave popup reported as type=normal as already rehosted", async () => {
    vi.stubGlobal("chrome", {
      windows: { getCurrent: vi.fn().mockResolvedValue({ type: "normal", id: 4 }) },
      tabs: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
    });
    await expect(isInStandalonePopupWindow()).resolves.toBe(true);
  });

  it("still rehosts from the toolbar bubble, which has no tab", async () => {
    vi.stubGlobal("chrome", {
      windows: { getCurrent: vi.fn().mockResolvedValue({ type: "normal", id: 1 }) },
      tabs: { getCurrent: vi.fn().mockResolvedValue(undefined) },
    });
    await expect(isInStandalonePopupWindow()).resolves.toBe(false);
  });
});

describe("reopenForExternalSigning", () => {
  it("reopens the form in a browser tab from the toolbar popup", async () => {
    const create = stubChrome(undefined);
    await expect(reopenForExternalSigning("/send")).resolves.toBe(true);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: "chrome-extension://id/popup.html#/send", active: true }),
    );
  });

  it("signs in place from a window or tab that survives focus loss", async () => {
    const create = stubChrome({ id: 7 });
    await expect(reopenForExternalSigning("/send")).resolves.toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});

it("opens focus-sensitive setup in a browser tab", async () => {
  const create = stubChrome(undefined);
  await openWalletPopup({ path: "/add-wallet", query: { setup: "external" } });
  expect(create).toHaveBeenCalledWith({ url: "chrome-extension://id/popup.html#/add-wallet?setup=external", active: true });
});
