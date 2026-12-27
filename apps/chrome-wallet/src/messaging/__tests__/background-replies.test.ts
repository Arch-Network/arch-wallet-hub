/**
 * The Approve page waits for an answer to each of these messages, so a
 * handler that fails must still send one, in that message's own shape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubExtensionStorage, stubWebLocks } from "../../state/__tests__/extension-realms";
import { DEFAULT_STATE } from "../../state/types";
import { migrateState } from "../../state/wallet-migrations";
import { bootBackground } from "./background-realm";

const boom = () => Promise.reject(new Error("boom"));

describe("service worker replies when a handler rejects", () => {
  let realm: Awaited<ReturnType<typeof bootBackground>>;

  beforeEach(async () => {
    stubExtensionStorage();
    stubWebLocks();
    vi.doMock("../vault-host", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../vault-host")>()),
      answerVaultRequest: boom,
    }));
    realm = await bootBackground(migrateState({ ...DEFAULT_STATE, initialized: true }).state);
  });
  afterEach(async () => {
    // The mocked handlers can answer before the worker finishes reading storage.
    const { syncProviderEvents } = await import("../provider-events");
    await syncProviderEvents();
    vi.doUnmock("../vault-host");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("answers a vault call with its error", async () => {
    await expect(realm.vault("getState")).resolves.toEqual({
      ok: false,
      error: { name: "Error", message: "boom" },
    });
  });

  it.each([
    ["CLAIM_REQUEST", "claim"],
    ["RELEASE_REQUEST", "release"],
  ] as const)("refuses %s", async (type, method) => {
    vi.spyOn(realm.pendingRequestsStore, method).mockImplementation(boom);
    await expect(realm.fromApprove({ type, requestId: "r", claimId: "c" })).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("fails APPROVE_REQUEST and REJECT_REQUEST", async () => {
    vi.spyOn(realm.pendingRequestsStore, "take").mockImplementation(boom);
    await expect(realm.fromApprove({ type: "APPROVE_REQUEST", requestId: "r", claimId: "c" })).resolves.toEqual({
      ok: false,
      error: "Could not deliver the approval",
    });
    await expect(realm.fromApprove({ type: "REJECT_REQUEST", requestId: "r" })).resolves.toEqual({ ok: false });
  });
});
