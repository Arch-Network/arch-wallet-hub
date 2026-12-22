/**
 * Stand-ins for what the extension's contexts share. Each context (popup,
 * side panel, approve window, service worker) loads its own copy of every
 * module. `startWorker` gives a test the service worker's copy, which holds
 * the encryption key, and `openPage` a wallet page's, which reaches the
 * worker through `chrome.runtime.sendMessage`.
 */
import { vi } from "vitest";
import type { VaultRequest, VaultResponse } from "../../messaging/vault-rpc";
import { DEFAULT_STATE, type StoredState, type WalletAccount } from "../types";

/** Chrome serializes extension messages this way. */
const asJson = <T>(value: T): T => JSON.parse(JSON.stringify(value));

let answer: ((message: VaultRequest) => Promise<VaultResponse>) | undefined;

type Listener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void;

/** `chrome.storage` whose calls take a while, so they interleave as real ones do. */
export function stubExtensionStorage() {
  const listeners: Listener[] = [];
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, Math.floor(Math.random() * 4)));
  const makeArea = (areaName: string) => {
    const data: Record<string, unknown> = {};
    const area = {
      get: vi.fn(async (keys: string | string[] | null) => {
        await tick();
        const wanted = keys === null ? Object.keys(data) : ([] as string[]).concat(keys);
        return structuredClone(Object.fromEntries(wanted.filter((k) => k in data).map((k) => [k, data[k]])));
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        await tick();
        const changes = Object.fromEntries(
          Object.entries(items).map(([k, v]) => [k, { oldValue: data[k], newValue: v }]),
        );
        Object.assign(data, structuredClone(items));
        listeners.forEach((l) => l(changes, areaName));
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        await tick();
        const present = ([] as string[]).concat(keys).filter((k) => k in data);
        const changes = Object.fromEntries(present.map((k) => [k, { oldValue: data[k] }]));
        for (const k of present) delete data[k];
        if (present.length > 0) listeners.forEach((l) => l(changes, areaName));
      }),
    };
    return { data, area };
  };
  const local = makeArea("local");
  const session = makeArea("session");
  vi.stubGlobal("chrome", {
    storage: {
      local: local.area,
      session: session.area,
      onChanged: { addListener: (l: Listener) => listeners.push(l) },
    },
    runtime: {
      sendMessage: vi.fn(async (message: VaultRequest) => {
        if (!answer) throw new Error("Could not establish connection. Receiving end does not exist.");
        return asJson(await answer(asJson(message)));
      }),
      getPlatformInfo: vi.fn(async () => ({})),
    },
  });
  return { local, session };
}

/** A first-come, first-served `navigator.locks` for exclusive locks. */
export function stubWebLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const request = vi.fn((name: string, _opts: unknown, fn: () => Promise<unknown>) => {
    const run = (queues.get(name) ?? Promise.resolve()).then(fn);
    queues.set(name, run.catch(() => undefined));
    return run;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  return request;
}

/** A new service worker. Starting another one models a restart: pages then talk to that one. */
export async function startWorker() {
  answer = undefined;
  const page = await openPage();
  const { keystore } = await import("../../crypto/keystore");
  const { answerVaultRequest, startVaultHost } = await import("../../messaging/vault-host");
  const onUnlock = vi.fn();
  startVaultHost({ onUnlock });
  answer = (message) => answerVaultRequest(message, true);
  return { ...page, keystore, onUnlock };
}

/** A popup, side panel or approve window. */
export async function openPage() {
  vi.resetModules();
  const { walletStore } = await import("../wallet-store");
  const { signerForAccount } = await import("../../signers/Signer");
  const { withKeystoreLock } = await import("../../crypto/keystore-lock");
  const { sessionManager } = await import("../../session/SessionManager");
  return { walletStore, signerForAccount, withKeystoreLock, sessionManager };
}

export function walletAccount(id: string): WalletAccount {
  return {
    id,
    label: id,
    btcAddress: `tb1q${id}`,
    publicKeyHex: "02" + "aa".repeat(32),
    kind: "external",
    turnkeyResourceId: "",
    organizationId: "",
    authMethod: "external",
    externalProvider: "xverse",
    linkedWalletId: id,
    createdAt: 1,
  } as WalletAccount;
}

export function walletState(overrides: Partial<StoredState> = {}): StoredState {
  return {
    ...structuredClone(DEFAULT_STATE),
    initialized: true,
    locked: false,
    accounts: [walletAccount("a")],
    activeAccountId: "a",
    ...overrides,
  };
}
