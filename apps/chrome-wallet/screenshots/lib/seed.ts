// What we put in chrome.storage.local before capturing a screen. With
// `password`, the wallet is then unlocked with it.
export interface StorageSeed {
  local?: Record<string, unknown>;
  password?: string;
  /** Entries for `chrome.storage.session`, such as a pending request. */
  session?: Record<string, unknown>;
}

// Must mirror src/crypto/keystore.ts so the app recognizes the blob.
const KEYSTORE_KEY = "arch_wallet_keystore";
const KEYSTORE_SCHEMA = 2;
const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEYSTORE_PASSWORD = "screenshot-harness";

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

async function sealState(state: Record<string, unknown>): Promise<Record<string, unknown>> {
  const subtle = globalThis.crypto.subtle;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));

  const baseKey = await subtle.importKey(
    "raw",
    new TextEncoder().encode(KEYSTORE_PASSWORD),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const key = await subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(JSON.stringify(state)),
    ),
  );
  const now = Date.now();

  return {
    schema: KEYSTORE_SCHEMA,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
    iterations: PBKDF2_ITERATIONS,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Build a storage seed that puts the wallet into the LOCKED state so the
 * harness can capture the Unlock screen WITHOUT any real wallet/secret.
 *
 * We seal a throwaway, empty state under a throwaway password using the exact
 * same crypto as the in-app keystore (AES-GCM + PBKDF2-SHA256). The result is
 * a structurally valid `arch_wallet_keystore` blob that nothing has unlocked, which
 * the App router renders as `<Unlock/>`. Nothing here is sensitive: there is
 * no mnemonic, no account, and the password is a constant.
 */
export async function makeLockedKeystoreSeed(): Promise<StorageSeed> {
  const keystore = await sealState({});
  return {
    local: {
      [KEYSTORE_KEY]: keystore,
    },
  };
}

/**
 * Produce an unlocked, synthetic wallet holding `accounts`, with
 * `activeAccountId` selected and `connectedSites` already approved. The matching capture fixture intercepts
 * every request to its private host, so no credentials, wallet, network,
 * or live service are used.
 */
export async function makeDeterministicWalletSeed(
  accounts: Array<Record<string, unknown>>,
  activeAccountId: string,
  connectedSites: Record<string, unknown> = {},
  network: "testnet4" | "mainnet" = "testnet4",
): Promise<StorageSeed> {
  const keystore = await sealState({
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network,
    activeAccountId,
    accounts,
    connectedSites,
    hubBaseUrl: "https://screenshots.arch.network",
    hubApiKey: "screenshot-key",
    indexerBaseUrl: "",
    indexerApiKey: "",
    openAs: "popup",
    recentRecipients: [],
    contacts: [],
    autoLockMinutes: 15,
    sentryOptIn: false,
    debugMode: false,
  });

  return {
    local: {
      [KEYSTORE_KEY]: keystore,
      arch_wallet_install_id: "screenshot-install",
    },
    password: KEYSTORE_PASSWORD,
  };
}

