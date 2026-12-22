import { p256 } from "@noble/curves/p256";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletAccount } from "../../state/types";
import { bytesToHex, hexToBytes } from "../../utils/hex";
import { derSignatureHex, signWithTurnkey } from "../turnkey-stamp";

const account = { id: "a", organizationId: "org", btcAddress: "bc1pexample" } as WalletAccount;
const digest = "ab".repeat(32);
let publicKeyHex: string;
let fetchMock: ReturnType<typeof vi.fn>;
let snapshot: Record<string, unknown> | undefined;

/** Just enough of IndexedDB to read two keys in one transaction. */
function stubIndexedDb(entries: Record<string, unknown>) {
  const transaction: Record<string, unknown> = {
    objectStore: () => ({ transaction, get: (key: string) => ({ result: entries[key] }) }),
  };
  const db = {
    close: vi.fn(),
    transaction: () => {
      queueMicrotask(() => (transaction.oncomplete as () => void)());
      return transaction;
    },
  };
  const open = () => {
    const request: Record<string, unknown> = { result: db };
    queueMicrotask(() => (request.onsuccess as () => void)());
    return request;
  };
  vi.stubGlobal("indexedDB", { open });
}

beforeEach(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  publicKeyHex = bytesToHex(p256.ProjectivePoint.fromHex(raw).toRawBytes(true));
  stubIndexedDb({ "turnkeyKeyPair-pub": publicKeyHex, "turnkeyKeyPair-priv": pair.privateKey });
  snapshot = { accountId: "a", expiresAt: Date.now() + 600_000, publicKeyHex };
  vi.stubGlobal("chrome", {
    storage: { session: { get: async () => ({ "arch-wallet:session-snapshot": snapshot }) } },
  });
  fetchMock = vi.fn(async () =>
    Response.json({
      activity: { status: "ACTIVITY_STATUS_COMPLETED", result: { signRawPayloadResult: { r: "11".repeat(32), s: "22".repeat(32) } } },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

describe("signWithTurnkey", () => {
  it("stamps the request with the session key and returns r||s", async () => {
    expect(await signWithTurnkey(account, digest)).toBe("11".repeat(32) + "22".repeat(32));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.turnkey.com/public/v1/submit/sign_raw_payload");
    expect(JSON.parse(init.body)).toMatchObject({
      organizationId: "org",
      parameters: { signWith: "bc1pexample", payload: digest, hashFunction: "HASH_FUNCTION_NO_OP" },
    });
    const stamp = JSON.parse(atob(init.headers["X-Stamp"].replace(/-/g, "+").replace(/_/g, "/")));
    expect(stamp).toMatchObject({ publicKey: publicKeyHex, scheme: "SIGNATURE_SCHEME_TK_API_P256" });
    const signature = p256.Signature.fromDER(stamp.signature).toCompactRawBytes();
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(init.body)));
    expect(p256.verify(signature, hash, hexToBytes(publicKeyHex), { lowS: false })).toBe(true);
  });

  it.each([
    ["there is no session", () => (snapshot = undefined)],
    ["the session is another account's", () => (snapshot!.accountId = "b")],
    ["the session is about to expire", () => (snapshot!.expiresAt = Date.now() + 10_000)],
    ["another window replaced the key", () => (snapshot!.publicKeyHex = "02" + "aa".repeat(32))],
  ])("asks for a session without a request when %s", async (_name, change) => {
    change();
    await expect(signWithTurnkey(account, digest)).rejects.toMatchObject({ code: "session_needed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a new session when Turnkey no longer knows the key", async () => {
    fetchMock.mockResolvedValue(Response.json({}, { status: 401 }));
    await expect(signWithTurnkey(account, digest)).rejects.toMatchObject({ code: "session_needed" });
  });

  it("fails when the activity didn't complete", async () => {
    fetchMock.mockResolvedValue(Response.json({ activity: { status: "ACTIVITY_STATUS_CONSENSUS_NEEDED" } }));
    await expect(signWithTurnkey(account, digest)).rejects.toMatchObject({ code: "signing_failed" });
  });
});

describe("derSignatureHex", () => {
  it.each([
    ["f0".repeat(32), "01".repeat(32)],
    ["00".repeat(3) + "7f".repeat(29), "00".repeat(31) + "80"],
  ])("round-trips through a DER parser", (r, s) => {
    const parsed = p256.Signature.fromDER(derSignatureHex(Uint8Array.from(Buffer.from(r + s, "hex"))));
    expect([parsed.r, parsed.s]).toEqual([BigInt(`0x${r}`), BigInt(`0x${s}`)]);
  });
});
