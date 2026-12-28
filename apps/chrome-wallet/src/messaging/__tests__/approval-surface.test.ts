import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { approvalNeedsTab, isApprovalTab, presentApproval, toolbarApproval } from "../approval-surface";
import { signFromContext } from "../signing-gate";
import { pendingRequestsStore } from "../pending-requests";
import type { PendingRequest } from "../types";

const request: PendingRequest = {
  id: "req", sourceTabId: 7, type: "CONNECT", createdAt: 10, origin: "https://dapp.test",
};

beforeEach(() => {
  let data: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => "chrome-extension://wallet" + path },
    storage: { session: {
      get: async () => structuredClone(data),
      set: async (next: Record<string, unknown>) => { Object.assign(data, structuredClone(next)); },
      remove: async (key: string) => { delete data[key]; },
    } },
    action: {
      getPopup: vi.fn(async () => "popup.html"),
      openPopup: vi.fn(async () => {}),
    },
    tabs: {
      get: async () => ({ active: true, windowId: 55, url: "chrome-extension://wallet/popup.html#/approve/req" }),
      query: async () => [{ id: 7, windowId: 55 }],
      create: vi.fn(async () => ({ id: 19 })),
    },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("stores the request before the popup loads and matches its active tab", async () => {
  const other = { ...request, id: "other", sourceTabId: 6 };
  await pendingRequestsStore.set(other);
  let mounted;
  vi.mocked(chrome.action.openPopup).mockImplementationOnce(async () => {
    mounted = await toolbarApproval();
  });
  await presentApproval(request, false);
  expect(mounted).toEqual({ ...request, toolbarWindowId: 55 });
  expect(chrome.action.openPopup).toHaveBeenCalledWith({ windowId: 55 });
  expect(chrome.tabs.create).not.toHaveBeenCalled();
});

it.each(["linked signer", "disabled action", "popup declined"])("uses a browser tab for %s", async (reason) => {
  if (reason === "disabled action") vi.mocked(chrome.action.getPopup).mockResolvedValueOnce("");
  if (reason === "popup declined") vi.mocked(chrome.action.openPopup).mockRejectedValueOnce(new Error("Unavailable"));
  await presentApproval(request, reason === "linked signer");
  expect(chrome.tabs.create).toHaveBeenCalledWith({
    url: "chrome-extension://wallet/popup.html#/approve/req", active: true,
  });
  expect(await pendingRequestsStore.get("req")).toMatchObject({ approvalTabId: 19 });
  expect(await toolbarApproval()).toBeUndefined();
});

it("keeps concurrent requests from different tabs and completes each once", async () => {
  const other = { ...request, id: "other", sourceTabId: 6 };
  await Promise.all([pendingRequestsStore.set(request), pendingRequestsStore.set(other)]);
  expect(await pendingRequestsStore.reserveToolbar("req", 55)).toBe(true);
  expect(await pendingRequestsStore.reserveToolbar("other", 55)).toBe(false);
  expect(await pendingRequestsStore.take("req", r => r.type === "SIGN_PSBT")).toBeNull();
  const results = await Promise.all([pendingRequestsStore.take("req"), pendingRequestsStore.take("req")]);
  expect(results).toEqual([{ ...request, toolbarWindowId: 55 }, null]);
  expect(await pendingRequestsStore.list()).toEqual([other]);
});

it("releases the slot when Chrome cannot show either surface", async () => {
  vi.mocked(chrome.tabs.create).mockRejectedValueOnce(new Error("Cannot open"));
  await expect(presentApproval(request, true)).rejects.toThrow("Cannot open");
  expect(await pendingRequestsStore.list()).toEqual([]);
});

it("binds the toolbar once and checks ownership even when tab URLs are hidden", async () => {
  await presentApproval(request, false);
  expect(await pendingRequestsStore.bindToolbar(request.id)).toBe(true);
  expect(await pendingRequestsStore.bindToolbar(request.id)).toBe(false);
  expect(await toolbarApproval()).toBeUndefined();
  const tabRequest = { ...request, approvalTabId: 19 };
  Object.assign(chrome.tabs, { get: async () => ({ id: 19 }) });
  const getContexts = vi.fn(async () => [{ frameId: 0, documentUrl: chrome.runtime.getURL("/popup.html#/approve/req") }]);
  Object.assign(chrome.runtime, { getContexts });
  expect(await isApprovalTab(tabRequest)).toBe(true);
  getContexts.mockResolvedValueOnce([]);
  expect(await isApprovalTab(tabRequest)).toBe(false);
});

it("requires spend authorization before signing in a toolbar approval", async () => {
  await presentApproval({ ...request, type: "SEND_TRANSFER" }, false);
  await pendingRequestsStore.bindToolbar(request.id);
  const sign = vi.fn(async () => "signature");
  await expect(signFromContext("toolbar", sign)).rejects.toThrow(/spend caps/);
  expect(sign).not.toHaveBeenCalled();
});

it.each<[string, PendingRequest["type"], boolean, Parameters<typeof approvalNeedsTab>[2], boolean, boolean?]>([
  ["an email wallet that needs a code", "SIGN_PSBT", true, { kind: "turnkey", authMethod: "email" }, true],
  ["an email wallet with a session", "SIGN_PSBT", true, { kind: "turnkey", authMethod: "email" }, false, true],
  ["a passkey wallet", "SIGN_PSBT", true, { kind: "turnkey", authMethod: "passkey" }, true],
  ["a linked wallet", "SEND_TRANSFER", true, { kind: "external", authMethod: "external" }, true],
  ["a locked wallet asked to sign", "SIGN_MESSAGE", false, null, true],
  ["a locked wallet asked to connect", "CONNECT", false, null, true],
  ["an unlocked wallet asked to connect", "CONNECT", true, null, false],
  ["a recovery phrase wallet", "SEND_TRANSFER", true, { kind: "local", authMethod: "seed" }, false],
])("chooses a tab or the toolbar for %s", (_name, type, unlocked, signer, tab, sessionLive = false) => {
  expect(approvalNeedsTab(type, unlocked, signer, sessionLive)).toBe(tab);
});
