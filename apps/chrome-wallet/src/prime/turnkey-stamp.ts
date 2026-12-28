/**
 * Signs one 32-byte digest with a Turnkey account from the service worker.
 *
 * `SessionStampedSigner` can't run here: its stamper needs `window`, and the
 * Turnkey SDK doesn't fit the worker's bundle. The session key it uses is a
 * non-extractable key in IndexedDB, which the worker can use directly.
 * Wallet pages open the session (that needs a user gesture); this only uses it.
 */
import { SHARED_SESSION_KEY } from "../session/close-session";
import { SESSION_EXPIRY_SLACK_SECONDS, TURNKEY_API_BASE_URL } from "../session/constants";
import type { WalletAccount } from "../state/types";
import { bytesToHex } from "../utils/hex";
import { FundingError } from "./funding-types";

const TIMEOUT_MS = 20_000;

/** The session key pair `@turnkey/indexed-db-stamper` 1.x keeps. */
function readSessionKey(): Promise<{ publicKeyHex: unknown; privateKey: unknown }> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("TurnkeyStamperDB", 1);
    open.onupgradeneeded = () => void open.result.createObjectStore("KeyStore");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const store = db.transaction("KeyStore", "readonly").objectStore("KeyStore");
      const publicKey = store.get("turnkeyKeyPair-pub");
      const privateKey = store.get("turnkeyKeyPair-priv");
      store.transaction.oncomplete = () => {
        db.close();
        resolve({ publicKeyHex: publicKey.result, privateKey: privateKey.result });
      };
      store.transaction.onerror = () => {
        db.close();
        reject(store.transaction.error);
      };
    };
  });
}

/** The account's signing session, if it has more than `spareMs` left. */
export async function liveSession(accountId: string, spareMs = 0): Promise<{ publicKeyHex: unknown } | null> {
  const snapshot = (await chrome.storage.session.get(SHARED_SESSION_KEY))[SHARED_SESSION_KEY];
  const left = snapshot?.accountId === accountId ? snapshot.expiresAt - SESSION_EXPIRY_SLACK_SECONDS * 1000 - Date.now() : 0;
  return left > spareMs ? snapshot : null;
}

async function openSessionKey(accountId: string): Promise<{ publicKeyHex: string; privateKey: CryptoKey }> {
  const snapshot = await liveSession(accountId);
  const key = snapshot ? await readSessionKey().catch(() => null) : null;
  // Another window may have replaced the key since this session was opened.
  if (!snapshot || !key?.privateKey || typeof key.publicKeyHex !== "string" || key.publicKeyHex !== snapshot.publicKeyHex) {
    throw new FundingError("session_needed");
  }
  return { publicKeyHex: key.publicKeyHex, privateKey: key.privateKey as CryptoKey };
}

/** ASN.1 DER, as hex, for the fixed-width r||s that WebCrypto returns. */
export function derSignatureHex(rs: Uint8Array): string {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const trimmed = [...bytes.subarray(start)];
    if (trimmed[0]! & 0x80) trimmed.unshift(0);
    return [2, trimmed.length, ...trimmed];
  };
  const body = [...integer(rs.subarray(0, 32)), ...integer(rs.subarray(32))];
  return bytesToHex([0x30, body.length, ...body]);
}

async function stamp(body: string, key: { publicKeyHex: string; privateKey: CryptoKey }): Promise<string> {
  const algorithm = { name: "ECDSA", hash: "SHA-256" };
  const rs = await crypto.subtle.sign(algorithm, key.privateKey, new TextEncoder().encode(body));
  const stamped = JSON.stringify({
    publicKey: key.publicKeyHex,
    scheme: "SIGNATURE_SCHEME_TK_API_P256",
    signature: derSignatureHex(new Uint8Array(rs)),
  });
  return btoa(stamped).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The 64-byte Schnorr signature over `digestHex`, as hex. */
export async function signWithTurnkey(account: WalletAccount, digestHex: string): Promise<string> {
  const key = await openSessionKey(account.id);
  const body = JSON.stringify({
    type: "ACTIVITY_TYPE_SIGN_RAW_PAYLOAD_V2",
    timestampMs: String(Date.now()),
    organizationId: account.organizationId,
    parameters: {
      signWith: account.btcAddress,
      payload: digestHex,
      encoding: "PAYLOAD_ENCODING_HEXADECIMAL",
      hashFunction: "HASH_FUNCTION_NO_OP",
    },
  });
  const res = await fetch(`${TURNKEY_API_BASE_URL}/public/v1/submit/sign_raw_payload`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Stamp": await stamp(body, key) },
    body,
    credentials: "omit",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw new FundingError("signing_failed");
  });
  if (res.status === 401 || res.status === 403) throw new FundingError("session_needed");
  const { activity } = (await res.json().catch(() => null)) ?? {};
  const signature = activity?.result?.signRawPayloadResult;
  if (activity?.status !== "ACTIVITY_STATUS_COMPLETED" || !signature) throw new FundingError("signing_failed");
  return `${signature.r}${signature.s}`;
}
