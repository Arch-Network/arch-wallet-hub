/**
 * Boots the real `entrypoints/background.ts` on a sealed keystore. Call
 * `stubExtensionStorage` and `stubWebLocks` (extension-realms.ts) first.
 */
import { expect, vi } from "vitest";
import type { StoredState } from "../../state/types";

export const PASSWORD = "correct horse";

const event = () => {
  const listeners: Array<(...args: any[]) => any> = [];
  return { listeners, addListener: (l: (...args: any[]) => any) => listeners.push(l) };
};

export async function bootBackground(state: StoredState, tabs: object[] = []) {
  const onMessage = event();
  const onAlarm = event();
  const onWindowRemoved = event();
  const onIdleState = event();
  const alarms = new Map<string, { name: string; scheduledTime: number }>();
  const sendToTab = vi.fn(async (_tabId: number, _message: any): Promise<unknown> => undefined);
  let windows = 0;
  const opened = new Map<number, string>();
  Object.assign(chrome, {
    action: { onClicked: event(), setPopup: async () => {} },
    alarms: {
      create: (name: string, { delayInMinutes = 1 }: { delayInMinutes?: number }) =>
        void alarms.set(name, { name, scheduledTime: Date.now() + delayInMinutes * 60_000 }),
      get: async (name: string) => alarms.get(name),
      clear: async (name: string) => alarms.delete(name),
      onAlarm,
    },
    idle: { setDetectionInterval() {}, onStateChanged: onIdleState },
    runtime: {
      id: "ext",
      getURL: (path: string) => `chrome-extension://ext${path}`,
      onMessage,
      onConnect: event(),
      onInstalled: event(),
      getPlatformInfo: async () => ({}),
    },
    scripting: { executeScript: async () => [] },
    windows: {
      create: async () => ({ id: ++windows, tabs: [{ id: 1000 + windows }] }),
      get: async () => ({}),
      update: async () => ({}),
      remove: async () => {},
      onRemoved: onWindowRemoved,
    },
    tabs: {
      query: async () => tabs,
      create: async ({ url }: { url: string }) => {
        const id = ++windows;
        opened.set(id, url);
        return { id, url };
      },
      onRemoved: onWindowRemoved,
      remove: async (id: number) => opened.delete(id),
      update: async (id: number) => ({ id }),
      get: async (id: number) => ({ id, status: "complete", url: opened.get(id) }),
      onUpdated: { addListener() {}, removeListener() {} },
      sendMessage: sendToTab,
    },
  });
  vi.stubGlobal("self", new EventTarget());
  vi.stubGlobal("defineBackground", (main: () => void) => main());
  vi.resetModules();
  const { keystore } = await import("../../crypto/keystore");
  await keystore.seal(PASSWORD, state);
  await import("../../../entrypoints/background");
  const { pendingRequestsStore } = await import("../pending-requests");

  const send = (message: object, sender: object) =>
    new Promise<any>((resolve) => onMessage.listeners[0](message, sender, resolve));
  /** From the toolbar popup or a dedicated approval tab. */
  const fromApprove = (message: object, approvalTabId?: number) =>
    send(message, {
      id: "ext",
      url: "chrome-extension://ext/popup.html",
      ...(approvalTabId !== undefined && { tab: { id: approvalTabId, windowId: 1 } }),
    });
  /** The answer the worker pushed to the tab for `requestId`. */
  const answerTo = async (requestId: string) => {
    const find = () => sendToTab.mock.calls.find(([, m]) => m.requestId === requestId)?.[1].response;
    await vi.waitFor(() => expect(find()).toBeDefined());
    return find();
  };
  const vault = (method: string, ...args: unknown[]) => fromApprove({ type: "WALLET_VAULT", method, args });
  return {
    send,
    fromApprove,
    answerTo,
    vault,
    sendToTab,
    keystore,
    pendingRequestsStore,
    /** When the alarm is due, as `Date.now()` counts. */
    alarmDue: (name: string) => alarms.get(name)?.scheduledTime,
    /** The computer going idle, locking its screen, or coming back. */
    idleState: (state: "idle" | "locked" | "active") => onIdleState.listeners[0](state),
    runAlarm: (name: string) => onAlarm.listeners[0]({ name }),
    closeWindow: (windowId: number) => onWindowRemoved.listeners[0](windowId),
  };
}
