/**
 * How wallet pages call `wallet-vault.ts` in the service worker: the
 * message, the list of methods they may call, and the encoding.
 */
import { KeystoreLockedError, WrongPasswordError } from "../crypto/keystore-public";
import type { Vault } from "../state/wallet-vault";

export const VAULT_MESSAGE = "WALLET_VAULT";

export const VAULT_METHODS = [
  "getState",
  "requireUnlockedState",
  "isUnlocked",
  "completeOnboarding",
  "sealLegacyState",
  "unlock",
  "lock",
  "reset",
  "changePassword",
  "addAccount",
  "recoverAccount",
  "setActiveAccount",
  "forgetAccount",
  "updateAccount",
  "getActiveAccount",
  "getAccountForOrigin",
  "getLocalSeed",
  "getLocalPassphrase",
  "deriveLocalKeys",
  "signLocalArchPayload",
  "signLocalPsbt",
  "setNetwork",
  "setViewLegacyLocalKey",
  "setAutoLockMinutes",
  "setSentryOptIn",
  "setDebugMode",
  "setHubConfig",
  "setIndexerConfig",
  "setOpenAs",
  "connectSite",
  "setSitePermissions",
  "setSiteSpendingCaps",
  "checkRequestSpend",
  "authorizeRequest",
  "disconnectSite",
  "isSiteConnected",
  "getSitePermissions",
  "addRecentRecipient",
  "removeRecentRecipient",
  "clearRecentRecipients",
  "upsertContact",
  "removeContact",
] as const satisfies readonly (keyof Vault)[];

export type VaultMethod = (typeof VAULT_METHODS)[number];

export interface VaultRequest {
  type: typeof VAULT_MESSAGE;
  method: VaultMethod;
  args: unknown[];
}

export type VaultResponse =
  | { ok: true; value: unknown }
  | { ok: false; error: { name: string; message: string } };

export function isVaultMethod(method: unknown): method is VaultMethod {
  return (VAULT_METHODS as readonly unknown[]).includes(method);
}

const UNDEFINED = "$undefined";

/**
 * Chrome sends messages as JSON, which drops `undefined` properties and
 * turns `undefined` arguments into null. Both mean something here: a site's
 * spending cap is cleared by setting it to undefined.
 */
export function encodeForMessage(value: unknown): unknown {
  if (value === undefined) return { [UNDEFINED]: true };
  if (Array.isArray(value)) return value.map(encodeForMessage);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodeForMessage(entry)]));
  }
  return value;
}

export function decodeFromMessage(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeFromMessage);
  if (value !== null && typeof value === "object") {
    if (UNDEFINED in value) return undefined;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodeFromMessage(entry)]));
  }
  return value;
}

export function errorToMessage(err: unknown): { name: string; message: string } {
  return err instanceof Error
    ? { name: err.name, message: err.message }
    : { name: "Error", message: String(err) };
}

export function errorFromMessage({ name, message }: { name: string; message: string }): Error {
  if (name === "WrongPasswordError") return new WrongPasswordError();
  if (name === "KeystoreLockedError") return new KeystoreLockedError();
  return Object.assign(new Error(message), { name });
}
