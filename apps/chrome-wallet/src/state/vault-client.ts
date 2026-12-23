/**
 * `vault`: the wallet state's methods, callable from any extension
 * context. The service worker, which owns `wallet-vault.ts`, registers it
 * here and calls it directly. Everywhere else a call is a message to the
 * service worker.
 */
import {
  VAULT_MESSAGE,
  VAULT_METHODS,
  type VaultMethod,
  type VaultRequest,
  type VaultResponse,
  decodeFromMessage,
  encodeForMessage,
  errorFromMessage,
} from "../messaging/vault-rpc";
import { withTimeout } from "../utils/timeout";
import type { Vault } from "./wallet-vault";

let ownVault: Vault | null = null;

export function provideVault(vault: Vault): void {
  ownVault = vault;
}

/** No vault method touches the network, so a longer silence is a lost answer. */
const ANSWER_TIMEOUT_MS = 20_000;

/** Safe to repeat when Chrome stopped the service worker before it answered. */
const REPEATABLE: ReadonlySet<VaultMethod> = new Set(["getState", "requireUnlockedState", "isUnlocked", "lock"]);

async function send(request: VaultRequest): Promise<VaultResponse> {
  const response: VaultResponse | undefined = await withTimeout(
    chrome.runtime.sendMessage(request),
    ANSWER_TIMEOUT_MS,
    "The service worker didn't answer in time",
  );
  if (!response) throw new Error("No response from the service worker");
  return response;
}

async function callWorker(method: VaultMethod, args: unknown[]): Promise<unknown> {
  const request: VaultRequest = { type: VAULT_MESSAGE, method, args: args.map(encodeForMessage) };
  let response: VaultResponse;
  try {
    response = await send(request).catch((err) => {
      if (REPEATABLE.has(method)) return send(request);
      throw err;
    });
  } catch (cause) {
    throw new Error(
      "The wallet restarted before it could answer. Unlock it again and check whether your last change was saved.",
      { cause },
    );
  }
  if (!response.ok) throw errorFromMessage(response.error);
  return decodeFromMessage(response.value);
}

function call(method: VaultMethod, args: unknown[]): Promise<unknown> {
  if (!ownVault) return callWorker(method, args);
  const run = ownVault[method] as (...args: unknown[]) => Promise<unknown>;
  return run.apply(ownVault, args);
}

export const vault = Object.fromEntries(
  VAULT_METHODS.map((method) => [method, (...args: unknown[]) => call(method, args)]),
) as unknown as Pick<Vault, VaultMethod>;
