/**
 * The encryption key and recovery phrases stay in the service worker.
 * Real encryption, and pages that reach the worker only by message; see
 * extension-realms.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { deriveLocalTaprootAccounts } from "../../crypto/local-seed";
import { legacyLocalKeyFrom } from "../local-account-keys";
import type { WalletAccount } from "../types";
import { openPage, startWorker, stubExtensionStorage, stubWebLocks, walletAccount } from "./extension-realms";

const PASSWORD = "correct horse";
const PHRASE =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const KEYS = deriveLocalTaprootAccounts(PHRASE);
const LEGACY = legacyLocalKeyFrom(KEYS, "testnet4");
const SITE = "https://dapp.example";
const HASH = "cd".repeat(32);

const seed: WalletAccount = {
  id: "local-1",
  label: "Seed",
  ...KEYS.testnet4,
  localKeys: KEYS,
  legacyLocalKey: LEGACY,
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 1,
};

const signedBy = (address: string, signatureHex: string) =>
  ecc.verifySchnorr(Buffer.from(HASH, "hex"), bitcoin.address.fromBech32(address).data, Buffer.from(signatureHex, "hex"));

describe("a wallet page and the service worker", () => {
  let storage: ReturnType<typeof stubExtensionStorage>;
  let worker: Awaited<ReturnType<typeof startWorker>>;
  let page: Awaited<ReturnType<typeof openPage>>;
  /** Everything the worker has sent to pages. */
  let received: unknown[];

  beforeEach(async () => {
    storage = stubExtensionStorage();
    stubWebLocks();
    received = [];
    worker = await startWorker();
    page = await openPage();
    const deliver = vi.mocked(chrome.runtime.sendMessage).getMockImplementation() as (m: unknown) => Promise<unknown>;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((async (message: unknown) => {
      const response = await deliver(message);
      received.push(response);
      return response;
    }) as never);
    await page.walletStore.completeOnboarding(PASSWORD, seed, "testnet4", { localMnemonic: PHRASE });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("no answer but a password-gated reveal contains the phrase", async () => {
    const { walletStore } = page;
    await walletStore.unlock(PASSWORD);
    await walletStore.getState();
    await walletStore.requireUnlockedState();
    await walletStore.addAccount(walletAccount("b"));
    await walletStore.recoverAccount(walletAccount("c"));
    await walletStore.getActiveAccount();
    await walletStore.deriveLocalKeys(PHRASE);
    await walletStore.sealLegacyState(PASSWORD, { accounts: [seed], localSeeds: { [seed.id]: PHRASE } });
    await expect(walletStore.getLocalSeed(seed.id, "wrong horse")).rejects.toMatchObject({ name: "WrongPasswordError" });

    expect(received.length).toBeGreaterThan(8);
    expect(JSON.stringify(received)).not.toContain("abandon");
    expect(JSON.stringify(received)).not.toContain("localSeeds");
    expect(await walletStore.getLocalSeed(seed.id, PASSWORD)).toBe(PHRASE);
  });

  it("changes made by a page keep the phrases it never saw", async () => {
    await page.walletStore.setNetwork("mainnet");
    await page.walletStore.addAccount(walletAccount("b"));
    await page.walletStore.forgetAccount("b");
    expect(await page.walletStore.getLocalSeed(seed.id, PASSWORD)).toBe(PHRASE);
  });

  it("session storage says that the wallet is unlocked and nothing else", async () => {
    await vi.waitFor(() => expect(storage.session.data).toEqual({ arch_wallet_unlocked: true }));
    await page.walletStore.lock();
    await vi.waitFor(() => expect(storage.session.data).toEqual({}));
    expect(await page.walletStore.getState()).toMatchObject({ locked: true, initialized: true, accounts: [] });
  });

  it("signs with the key of the address on screen, including the previous mainnet one", async () => {
    const sign = async () => {
      const account = (await page.walletStore.getActiveAccount())!;
      const { signature64Hex } = await page.signerForAccount(account).signArchPayload({
        signingRequestId: "r",
        payloadHex: HASH,
      });
      expect(signedBy(account.btcAddress, signature64Hex)).toBe(true);
      return account.btcAddress;
    };
    expect(await sign()).toBe(KEYS.testnet4.btcAddress);
    await page.walletStore.setNetwork("mainnet");
    expect(await sign()).toBe(KEYS.mainnet.btcAddress);
    await page.walletStore.setViewLegacyLocalKey(seed.id, true);
    expect(await sign()).toBe(LEGACY.btcAddress);
  });

  it("refuses to sign for an address the phrase doesn't control, and while locked", async () => {
    const other = deriveLocalTaprootAccounts("legal winner thank year wave sausage worth useful legal winner thank yellow");
    const sign = (address: string) =>
      page.signerForAccount({ ...seed, btcAddress: address }).signArchPayload({ signingRequestId: "r", payloadHex: HASH });
    await expect(sign(other.testnet4.btcAddress)).rejects.toThrow(/doesn't control/);
    await page.walletStore.lock();
    await expect(sign(seed.btcAddress)).rejects.toMatchObject({ name: "KeystoreLockedError" });
  });

  it("clears a spending cap that a page sets to undefined", async () => {
    const site = { origin: SITE, connectedAt: 1, accountId: seed.id };
    await page.walletStore.connectSite(SITE, site);
    await page.walletStore.setSiteSpendingCaps(SITE, { spendingLimitSatsPerDay: 1000 }, PASSWORD);
    expect(await page.walletStore.getSitePermissions(SITE)).toMatchObject({ spendingLimitSatsPerDay: 1000 });
    await page.walletStore.setSiteSpendingCaps(SITE, { spendingLimitSatsPerDay: undefined }, PASSWORD);
    expect((await page.walletStore.getSitePermissions(SITE))!.spendingLimitSatsPerDay).toBeUndefined();
  });

  describe("when Chrome restarts the service worker", () => {
    it("locks, tells open pages, and keeps everything that was stored", async () => {
      await page.walletStore.setAutoLockMinutes(42);
      await vi.waitFor(() => {
        expect(storage.session.data).toEqual({ arch_wallet_unlocked: true });
        expect(storage.local.data).toMatchObject({
          arch_wallet_has_recoverable_account_hint: false,
          arch_wallet_has_seed_wallet_hint: true,
        });
      });
      // Hint writes are fire-and-forget, so wait until storage stops changing
      // before treating later keys as restart traffic.
      let last = "";
      await vi.waitFor(() => {
        const now = JSON.stringify([storage.local.data, storage.session.data]);
        const quiet = now === last;
        last = now;
        expect(quiet).toBe(true);
      });
      const changes: string[] = [];
      chrome.storage.onChanged.addListener((c) => changes.push(...Object.keys(c)));

      const restarted = await startWorker();

      await vi.waitFor(() => expect(changes).toEqual(["arch_wallet_unlocked"]));
      expect(await restarted.keystore.isUnlocked()).toBe(false);
      expect(await page.walletStore.getState()).toMatchObject({ locked: true, initialized: true });
      await expect(page.walletStore.setNetwork("mainnet")).rejects.toMatchObject({ name: "KeystoreLockedError" });

      expect(await page.walletStore.unlock(PASSWORD)).toMatchObject({ autoLockMinutes: 42, network: "testnet4" });
      expect(await page.walletStore.getLocalSeed(seed.id, PASSWORD)).toBe(PHRASE);
      expect(restarted.onUnlock).toHaveBeenCalledOnce();
    });

    it("deletes the raw key an older build left in session storage", async () => {
      await page.walletStore.lock();
      storage.session.data.arch_wallet_session_key = "base64-kek";
      await startWorker();
      await vi.waitFor(() => expect(storage.session.data).toEqual({}));
    });

    it("repeats a read the old worker never answered, but not a change", async () => {
      const send = vi.mocked(chrome.runtime.sendMessage);
      const gone = new Error("The message channel closed before a response was received");
      send.mockClear().mockRejectedValueOnce(gone);
      expect(await page.walletStore.getState()).toMatchObject({ locked: false });
      expect(send).toHaveBeenCalledTimes(2);

      send.mockClear().mockRejectedValueOnce(gone);
      await expect(page.walletStore.setAutoLockMinutes(5)).rejects.toThrow(/check whether your last change was saved/);
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the worker alive while unlocked, and no longer", async () => {
    const ping = vi.mocked(chrome.runtime.getPlatformInfo);
    await worker.keystore.lock();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await worker.keystore.unlock(PASSWORD);
    vi.advanceTimersByTime(60_000);
    expect(ping).toHaveBeenCalledTimes(3);
    await worker.keystore.lock();
    vi.advanceTimersByTime(60_000);
    expect(ping).toHaveBeenCalledTimes(3);
  });
});
