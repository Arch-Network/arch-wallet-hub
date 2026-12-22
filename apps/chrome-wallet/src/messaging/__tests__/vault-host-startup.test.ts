import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWorker, stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";

const HUB_TOKENS = "arch-wallet:hub-session-tokens";
const SNAPSHOT = "arch-wallet:session-snapshot";
const leftover = () => ({ [HUB_TOKENS]: { token: "t" }, [SNAPSHOT]: { token: "s" }, unrelated: true });

describe("service worker restart", () => {
  let storage: ReturnType<typeof stubExtensionStorage>;

  beforeEach(() => {
    storage = stubExtensionStorage();
    stubWebLocks();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("drops the session entries of the wallet it came up locked on", async () => {
    const before = await startWorker();
    await before.keystore.seal("correct horse", walletState());
    Object.assign(storage.session.data, leftover());

    const restarted = await startWorker();

    expect(await restarted.keystore.isUnlocked()).toBe(false);
    await vi.waitFor(() => expect(storage.session.data).toEqual({ unrelated: true }));
  });

  it("keeps them before a wallet is sealed, as onboarding needs them", async () => {
    Object.assign(storage.session.data, leftover());
    await startWorker();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(storage.session.data).toEqual(leftover());
  });
});
