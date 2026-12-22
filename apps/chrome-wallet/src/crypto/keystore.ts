/**
 * AES-GCM encrypted keystore for the wallet state blob.
 *
 * Architecture:
 *   - Password -> PBKDF2-SHA256 (>=600k iters) -> 256-bit KEK
 *   - KEK -> AES-GCM encrypt the JSON-serialized AppState
 *   - Ciphertext + salt + iv stored in chrome.storage.local under
 *     KEYSTORE_KEY. Plaintext is never persisted.
 *   - The derived KEK is a non-extractable CryptoKey held only in this
 *     module's memory, and this module belongs to the service worker.
 *     It is never written to any chrome.storage area or sent to a page:
 *     pages reach the state through `wallet-vault.ts`.
 *   - Locking drops the key. So does Chrome stopping the service worker,
 *     which leaves the wallet locked. Unlocking re-derives it.
 *
 * Migration:
 *   - If a legacy plaintext `arch_wallet_state` blob is found and no
 *     keystore exists, `getMigrationStatus()` reports `needs_password`
 *     and onboarding prompts the user to set a password to seal the
 *     existing state. The legacy key is deleted after a successful seal.
 *
 * Concurrency:
 *   - `write`, `seal` and `wipe` are single steps of a larger update and
 *     don't lock: call them inside `withKeystoreLock`, together with the
 *     `read` the new state is based on. `unlock` and `changePassword`
 *     are complete operations and take the lock themselves.
 */

import { withKeystoreLock } from "./keystore-lock";
import {
  KEYSTORE_KEY,
  KeystoreLockedError,
  LEGACY_STATE_KEY,
  WrongPasswordError,
  readKeystoreBlob,
  type KeystoreBlob,
} from "./keystore-public";

const KEYSTORE_SCHEMA = 2;
const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * WebCrypto wants its BufferSources backed by ArrayBuffer (not
 * SharedArrayBuffer). lib.dom.d.ts as of TS 5.6 picks up the
 * `Uint8Array<ArrayBufferLike>` typing which trips that check, so we
 * pin everything to a concrete ArrayBuffer-backed Uint8Array here.
 */
function asBuffer(input: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(input.byteLength);
  new Uint8Array(out).set(input);
  return out;
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    asBuffer(enc.encode(password)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: asBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

let sessionKey: CryptoKey | null = null;
const lockListeners = new Set<(unlocked: boolean) => void>();

function setSessionKey(key: CryptoKey | null): void {
  const wasUnlocked = sessionKey !== null;
  sessionKey = key;
  const unlocked = key !== null;
  if (unlocked !== wasUnlocked) lockListeners.forEach((listener) => listener(unlocked));
}

async function writeKeystoreBlob(blob: KeystoreBlob): Promise<void> {
  await chrome.storage.local.set({ [KEYSTORE_KEY]: blob });
}

async function removeLegacyState(): Promise<void> {
  await chrome.storage.local.remove(LEGACY_STATE_KEY);
}

async function decryptBlob(blob: KeystoreBlob, key: CryptoKey): Promise<unknown> {
  const plaintextBytes = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asBuffer(base64ToBytes(blob.iv)) },
      key,
      asBuffer(base64ToBytes(blob.ciphertext)),
    ),
  );
  return JSON.parse(new TextDecoder().decode(plaintextBytes));
}

/**
 * Forget the session key if it still doesn't open the keystore once any
 * password change in progress has finished.
 */
async function dropStaleSessionKey(): Promise<void> {
  await withKeystoreLock(async () => {
    const blob = await readKeystoreBlob();
    const key = sessionKey;
    if (!blob || !key) return;
    try {
      await decryptBlob(blob, key);
    } catch {
      if (sessionKey === key) setSessionKey(null);
    }
  });
}

/** Encrypt `plaintextState` under a key derived from `password`, store it, and return the key. */
async function sealBlob(password: string, plaintextState: unknown): Promise<CryptoKey> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
  const json = JSON.stringify(plaintextState);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: asBuffer(iv) },
      key,
      asBuffer(new TextEncoder().encode(json)),
    ),
  );
  const now = Date.now();
  await writeKeystoreBlob({
    schema: KEYSTORE_SCHEMA,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
    iterations: PBKDF2_ITERATIONS,
    createdAt: now,
    updatedAt: now,
  });
  return key;
}

async function decryptWithPassword(password: string): Promise<{ key: CryptoKey; state: unknown }> {
  const blob = await readKeystoreBlob();
  if (!blob) throw new Error("No keystore initialized");
  const key = await deriveKey(password, base64ToBytes(blob.salt), blob.iterations);
  try {
    return { key, state: await decryptBlob(blob, key) };
  } catch {
    throw new WrongPasswordError();
  }
}

export const keystore = {
  async isSealed(): Promise<boolean> {
    return (await readKeystoreBlob()) !== null;
  },

  async isUnlocked(): Promise<boolean> {
    return sessionKey !== null;
  },

  /** Told every time the wallet goes from locked to unlocked or back. */
  onLockChange(listener: (unlocked: boolean) => void): void {
    lockListeners.add(listener);
  },

  /**
   * Initialize the keystore with a password and the initial plaintext
   * state. Used during onboarding and during legacy migration.
   * Call inside `withKeystoreLock`.
   */
  async seal(password: string, plaintextState: unknown): Promise<void> {
    if (!password || password.length < 8) {
      throw new Error("Password must be at least 8 characters");
    }
    const key = await sealBlob(password, plaintextState);
    setSessionKey(key);
    await removeLegacyState();
  },

  /**
   * Unlock with a password. Throws WrongPasswordError on bad input.
   * The derived key is cached for subsequent reads.
   */
  async unlock(password: string): Promise<unknown> {
    return withKeystoreLock(async () => {
      const { key, state } = await decryptWithPassword(password);
      setSessionKey(key);
      return state;
    });
  },

  /**
   * The plaintext state for someone who just typed the password. Unlike
   * `read`, an unlocked session isn't enough, and unlike `unlock`, the
   * session isn't touched. Throws WrongPasswordError on bad input.
   */
  async readWithPassword(password: string): Promise<unknown> {
    return (await decryptWithPassword(password)).state;
  },

  /**
   * Read the plaintext state using the cached session key. Returns null
   * if locked.
   */
  async read(): Promise<unknown | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const blob = await readKeystoreBlob();
      if (!blob) return null;
      const key = sessionKey;
      if (!key) return null;
      try {
        return await decryptBlob(blob, key);
      } catch {
        // A password change stores the new blob a moment before it swaps
        // the key: read both again.
      }
    }
    // Not awaited: the caller may be holding the lock this needs.
    void dropStaleSessionKey().catch(() => undefined);
    return null;
  },

  /**
   * Re-encrypt the existing plaintext with the current key under a fresh
   * IV. Used on every state write. Call inside `withKeystoreLock`, with
   * a state derived from a `read` made under the same lock.
   */
  async write(plaintextState: unknown): Promise<void> {
    const blob = await readKeystoreBlob();
    if (!blob) throw new Error("No keystore initialized");
    const key = sessionKey;
    if (!key) throw new KeystoreLockedError();
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const json = JSON.stringify(plaintextState);
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: asBuffer(iv) },
        key,
        asBuffer(new TextEncoder().encode(json)),
      ),
    );
    const next: KeystoreBlob = {
      ...blob,
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(ciphertext),
      updatedAt: Date.now(),
    };
    await writeKeystoreBlob(next);
  },

  /**
   * Change password by re-deriving a new KEK and re-encrypting the
   * current plaintext. The old password is required to authenticate
   * the change.
   */
  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 8) {
      throw new Error("New password must be at least 8 characters");
    }
    await withKeystoreLock(async () => {
      const { state } = await decryptWithPassword(oldPassword);
      const key = await sealBlob(newPassword, state);
      // Deriving the keys takes a while; if the wallet was locked
      // meanwhile it stays locked.
      if (sessionKey) setSessionKey(key);
    });
  },

  /**
   * Locks by dropping the KEK, before anything is awaited.
   * The encrypted blob remains; user must re-enter the password to
   * decrypt. Doesn't wait for `withKeystoreLock`: locking takes effect
   * at once, and an update in progress fails or finishes encrypted.
   */
  async lock(): Promise<void> {
    setSessionKey(null);
  },

  /**
   * Wipe everything — keystore blob, session key, and any lingering
   * legacy state. Used by Settings -> Reset Wallet. Call inside
   * `withKeystoreLock`, or an update in progress writes the blob back.
   */
  async wipe(): Promise<void> {
    setSessionKey(null);
    await chrome.storage.local.remove([KEYSTORE_KEY, LEGACY_STATE_KEY]);
  },
};
