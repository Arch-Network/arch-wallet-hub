/** Prime funding through the real service worker: `entrypoints/background.ts` on a sealed keystore. */
import * as ecc from "@bitcoinerlab/secp256k1";
import * as bitcoin from "bitcoinjs-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootBackground, PASSWORD } from "../../messaging/__tests__/background-realm";
import { stubExtensionStorage, stubWebLocks, walletAccount, walletState } from "../../state/__tests__/extension-realms";
import type { StoredState, WalletAccount } from "../../state/types";
import { migrateState } from "../../state/wallet-migrations";
import { hexToBytes } from "../../utils/hex";
import { archMessageHashHex, bip322TaprootDigest } from "../arch-message";
import { PRIME_BADGE_ALERTS_KEY } from "../types";
import { challengeText, MNEMONIC, READYZ, SEED_KEYS, USER_HEX } from "./bridge-fixtures";
import { failure, fakeBridge, outputKeyHex, TOKEN, VAULT_ADDRESS } from "./fake-bridge";

const { btcAddress } = SEED_KEYS.mainnet;
const DESTINATION = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const PAGE = { id: "ext", url: "chrome-extension://ext/popup.html" };
const MINUTE = 60_000;

const seedAccount = {
  id: "seed", label: "Seed", kind: "local", authMethod: "seed", turnkeyResourceId: "", organizationId: "", createdAt: 0,
  ...SEED_KEYS.mainnet,
} as WalletAccount;

function state(overrides: Partial<StoredState> = {}) {
  return walletState({
    network: "mainnet",
    accounts: [seedAccount, walletAccount("other")],
    activeAccountId: "seed",
    localSeeds: { seed: MNEMONIC },
    hubBaseUrl: "https://hub.test",
    hubApiKey: "k",
    ...overrides,
  });
}

let storage: ReturnType<typeof stubExtensionStorage>;

async function boot(overrides: Partial<StoredState> = {}) {
  // Start with a current wallet so background migrations cannot outlive the test.
  const worker = await bootBackground(migrateState(state(overrides)).state);
  const ask = (method: string, ...args: unknown[]) => worker.send({ type: "PRIME_FUND", method, args }, PAGE);
  return { ...worker, ask };
}

/** A promise that settles when the test says so. */
function gate<T>(value: () => T) {
  let release!: () => void;
  const reached = vi.fn();
  const opened = new Promise<void>((resolve) => (release = resolve));
  return { reached, release: () => release(), handler: async () => (reached(), await opened, value()) };
}

beforeEach(() => {
  storage = stubExtensionStorage();
  // Off, so every request seen here is a funding request.
  storage.local.data[PRIME_BADGE_ALERTS_KEY] = false;
  stubWebLocks();
});
afterEach(async () => {
  vi.useRealTimers();
  // Drain queued provider events before tearing down chrome.storage.
  const { syncProviderEvents } = await import("../../messaging/provider-events");
  await syncProviderEvents();
  vi.unstubAllGlobals();
});

describe("who can ask", () => {
  it("refuses content scripts and other extensions", async () => {
    const { send } = await boot();
    const bridge = fakeBridge();
    for (const sender of [{ id: "ext", url: "https://dapp.test/" }, { id: "other", url: PAGE.url }, {}]) {
      const answer = await send({ type: "PRIME_FUND", method: "btcStatus", args: [] }, sender);
      expect(answer).toHaveProperty("error");
      expect(answer.ok).not.toBe(true);
    }
    expect(bridge.calls).toEqual([]);
  });

  it("only runs the methods it offers", async () => {
    const { ask } = await boot();
    for (const method of ["constructor", "wipe", "toString"]) {
      expect(await ask(method)).toEqual({ ok: false, error: { code: "rejected" } });
    }
  });

  it.each([
    ["testnet4", { network: "testnet4" }, "mainnet_only"],
    ["a watch-only account", { accounts: [{ ...seedAccount, kind: "watch" }] }, "watch_only"],
    ["an account whose address isn't its Arch key's", { accounts: [{ ...seedAccount, kind: "turnkey", publicKeyHex: "aa".repeat(32) }] }, "no_mainnet_address"],
  ])("makes no request at all on %s", async (_name, overrides, code) => {
    const { ask } = await boot(overrides as Partial<StoredState>);
    const bridge = fakeBridge();
    const methods: Array<[string, ...unknown[]]> = [
      ["btcStatus"], ["previewBtcDeposit", 20_000], ["previewBtcWithdrawal", 20_000, DESTINATION], ["confirm", "x"],
      ["trackBtcWithdrawal", "3"], ["ausdStatus"], ["ausdDepositAddress", 1, "wallet"], ["ausdDeposits", 1],
    ];
    for (const [method, ...args] of methods) expect(await ask(method, ...args)).toEqual({ ok: false, error: { code } });
    expect(bridge.calls).toEqual([]);
  });
});

describe("BTC deposit", () => {
  it("previews, then signs and sends exactly that once", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    const { value: preview } = await ask("previewBtcDeposit", 20_000);
    expect(preview).toMatchObject({
      kind: "btc-deposit", amountSats: 20_000, fromAddress: btcAddress, depositAddress: VAULT_ADDRESS, bridgeFeeSats: 1000,
      receiveSats: 19_000, feeRate: 8,
    });
    expect(bridge.sentTo("/btc/tx")).toEqual([]);

    const { value: receipt } = await ask("confirm", preview.id);
    const sent = bridge.sentTo("/btc/tx");
    expect(sent).toHaveLength(1);
    const tx = bitcoin.Transaction.fromHex(sent[0]!.body.rawTxHex);
    expect(receipt).toEqual({ kind: "btc-deposit", txid: tx.getId() });
    expect(tx.outs[0]).toMatchObject({ value: 20_000n, script: bitcoin.address.toOutputScript(VAULT_ADDRESS) });
    expect(100_000 - tx.outs.reduce((sum, out) => sum + Number(out.value), 0)).toBe(preview.networkFeeSats);
    const prevout = bitcoin.address.toOutputScript(btcAddress);
    expect(ecc.verifySchnorr(tx.hashForWitnessV1(0, [prevout], [100_000n], 0), hexToBytes(outputKeyHex), tx.ins[0]!.witness[0]!)).toBe(true);

    expect(await ask("confirm", preview.id)).toEqual({ ok: false, error: { code: "preview_expired" } });
    expect(bridge.sentTo("/btc/tx")).toHaveLength(1);
  });

  it("sends nothing to an address that isn't this wallet's vault", async () => {
    const { ask } = await boot();
    for (const change of [{ address: btcAddress }, { registered: false }, { beneficiary: "x" }, { route: { destination: "lend" } }]) {
      const bridge = fakeBridge();
      const watch = bridge.handlers["/v1/watches"]!;
      bridge.handlers["/v1/watches"] = (body, init) => ({ ...(watch(body, init) as object), ...change });
      expect(await ask("previewBtcDeposit", 20_000)).toMatchObject({ ok: false, error: { code: "unverified_response" } });
    }
  });

  it.each([
    ["the region is blocked", { "/v1/watches": failure(451, { error: { code: "region_restricted" } }) }, "region_restricted"],
    ["deposits are paused", { "/deposit/readyz": () => ({ ...READYZ, current: { ...READYZ.current, paused: { deposits: true, withdrawals: false } } }) }, "deposits_paused"],
    ["the pause flag is missing", { "/deposit/readyz": () => ({ ...READYZ, current: { mint: READYZ.current.mint } }) }, "deposits_paused"],
    ["the bridge is on hold", { "/deposit/readyz": failure(503, { ...READYZ, ready: false, holds: ["unsafe_runtime"] }) }, "service_hold"],
    ["the bridge doesn't answer", { "/deposit/readyz": () => Promise.reject(new Error("offline")) }, "unavailable"],
    ["there are no coins", { "/utxo": () => [] }, "insufficient_btc"],
  ])("explains it when %s", async (_name, overrides, code) => {
    const { ask } = await boot();
    fakeBridge(overrides);
    expect(await ask("previewBtcDeposit", 20_000)).toMatchObject({ ok: false, error: { code } });
  });

  it("doesn't treat the bridge's own unfinished work as a hold", async () => {
    const { ask } = await boot();
    fakeBridge({ "/deposit/readyz": failure(503, { ...READYZ, ready: false, holds: ["customer_work_incomplete"] }) });
    expect((await ask("btcStatus")).value).toMatchObject({ depositBlock: null, withdrawalBlock: null, abtcSats: 50_000 });
  });

  it("keeps to the bridge's limits", async () => {
    const { ask } = await boot();
    fakeBridge();
    expect((await ask("previewBtcDeposit", 11_999)).error).toEqual({
      code: "amount_outside_limits", details: { minimum_sats: "12000", maximum_sats: "200000000" },
    });
    for (const amount of [0, -1, 1.5, NaN, "20000"]) expect((await ask("previewBtcDeposit", amount)).error.code).toBe("invalid_amount");
  });

  it.each([[400, "rejected"], [500, "outcome_unknown"]])("reads a node's %i to the broadcast as %s", async (status, code) => {
    const { ask } = await boot();
    const message = `Indexer error ${status} Bad (https://i.test): no`;
    fakeBridge({ "/btc/tx": failure(502, { statusCode: 502, error: "BadGateway", message }) });
    const { value } = await ask("previewBtcDeposit", 20_000);
    const answer = await ask("confirm", value.id);
    expect(answer.error).toMatchObject({ code, details: { txid: expect.stringMatching(/^[0-9a-f]{64}$/) } });
  });
});

describe("a send with an unknown outcome", () => {
  /** A deposit whose broadcast answered 502: it may or may not be out. */
  async function unknownDeposit() {
    const worker = await boot();
    const message = "Indexer error 500 Bad (https://i.test): no";
    const bridge = fakeBridge({ "/btc/tx": failure(502, { statusCode: 502, error: "BadGateway", message }) });
    const { value: preview } = await worker.ask("previewBtcDeposit", 20_000);
    expect((await worker.ask("confirm", preview.id)).error.code).toBe("outcome_unknown");
    const unresolved = async () => (await worker.ask("unresolved", "btc-deposit")).value;
    return { ...worker, bridge, preview, unresolved };
  }

  it("is kept, and no second one is made until it is dismissed", async () => {
    const { ask, bridge, preview, unresolved } = await unknownDeposit();
    const record = { preview, details: { txid: expect.stringMatching(/^[0-9a-f]{64}$/) } };
    expect(await unresolved()).toEqual(record);
    expect(await ask("previewBtcDeposit", 20_000)).toMatchObject({
      ok: false, error: { code: "outcome_unknown", details: record.details },
    });
    expect(bridge.sentTo("/btc/tx")).toHaveLength(1);
    // The other direction is a different transfer.
    expect((await ask("previewBtcWithdrawal", 20_000, DESTINATION)).ok).toBe(true);
    expect(await unresolved()).toEqual(record);

    await ask("acknowledge", "btc-deposit");
    expect(await unresolved()).toBeNull();
    expect((await ask("previewBtcDeposit", 20_000)).ok).toBe(true);
  });

  it("is forgotten on lock", async () => {
    const { vault, keystore, unresolved } = await unknownDeposit();
    await vault("lock");
    await keystore.unlock(PASSWORD);
    expect(await unresolved()).toBeNull();
  });

  it("is forgotten when the account is switched", async () => {
    const { vault, unresolved } = await unknownDeposit();
    await vault("setActiveAccount", "other");
    await vault("setActiveAccount", "seed");
    expect(await unresolved()).toBeNull();
  });
});

describe("BTC withdrawal", () => {
  it("shows the withdrawal, then signs and admits the verified message", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    const { value: preview } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    expect(preview).toMatchObject({
      kind: "btc-withdrawal", amountSats: 20_000, destination: DESTINATION, payoutFeeSats: 500, maxMinerFeeSats: 10_000,
      fromArchAddress: SEED_KEYS.mainnet.archAddress,
    });
    // Neither the message nor the signature is the page's business.
    expect(JSON.stringify(preview)).not.toMatch(/signature|account_keys|blockhash/);
    expect(bridge.sentTo("/admit")).toEqual([]);

    expect((await ask("confirm", preview.id)).value).toEqual({ kind: "btc-withdrawal", nonce: "3" });
    const { body } = bridge.sentTo("/admit")[0]!;
    expect(body).toMatchObject({ nonce: "3", amount_sats: "20000", signed: { version: 0 } });
    const digest = bip322TaprootDigest(btcAddress, archMessageHashHex(body.signed.message));
    expect(ecc.verifySchnorr(digest, hexToBytes(outputKeyHex), Uint8Array.from(body.signed.signatures[0]))).toBe(true);

    expect((await ask("trackBtcWithdrawal", "3")).value).toEqual({ state: "Completed", payoutTxid: "cd".repeat(32) });
    expect(bridge.sentTo("/track")).toHaveLength(1);
  });

  it("starts at nonce 0 for an account that never withdrew", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    for (const [key, data] of bridge.accounts) if (data.length === 82) bridge.accounts.delete(key);
    expect((await ask("previewBtcWithdrawal", 20_000, DESTINATION)).ok).toBe(true);
    expect(bridge.sentTo("/build")[0]!.body.nonce).toBe("0");
  });

  it("won't preview a build that does something else", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    const build = bridge.handlers["/v1/withdrawals/build"]!;
    bridge.handlers["/v1/withdrawals/build"] = (body, init) => build({ ...body, amount_sats: "40000" }, init);
    expect((await ask("previewBtcWithdrawal", 20_000, DESTINATION)).error.code).toBe("unverified_response");
  });

  it("checks the destination and the balance first", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    for (const address of ["", "bc1qnope", SEED_KEYS.testnet4.btcAddress]) {
      expect((await ask("previewBtcWithdrawal", 20_000, address)).error.code).toBe("invalid_destination");
    }
    expect((await ask("previewBtcWithdrawal", 60_000, DESTINATION)).error).toEqual({
      code: "insufficient_balance", details: { available_units: "50000" },
    });
    expect(bridge.sentTo("/build")).toEqual([]);
  });

  it.each([
    [400, { error: "bad" }, "rejected"],
    [409, { error: { code: "withdrawal_not_accepted_stale" } }, "rejected"],
    [409, { error: "state_conflict" }, "outcome_unknown"],
    [503, {}, "outcome_unknown"],
  ])("reads a %i from admit as %j -> %s", async (status, body, code) => {
    const { ask } = await boot();
    fakeBridge({ "/v1/withdrawals/admit": failure(status, body) });
    const { value } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    expect((await ask("confirm", value.id)).error.code).toBe(code);
  });
});

describe("one signature at a time", () => {
  it("sends once when confirmed twice, from any window", async () => {
    const { ask } = await boot();
    const admit = gate(() => ({}));
    const bridge = fakeBridge({ "/v1/withdrawals/admit": admit.handler });
    const { value } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    const first = ask("confirm", value.id);
    expect((await ask("confirm", value.id)).error.code).toBe("in_progress");
    await vi.waitFor(() => expect(admit.reached).toHaveBeenCalled());
    expect((await ask("ausdDepositAddress", 1, "wallet")).error.code).toBe("in_progress");
    admit.release();
    expect((await first).ok).toBe(true);
    expect(bridge.sentTo("/admit")).toHaveLength(1);
  });

  it("won't confirm a preview that was replaced, is old, or was made for another account", async () => {
    const { ask, vault } = await boot();
    const bridge = fakeBridge();
    const replaced = (await ask("previewBtcWithdrawal", 20_000, DESTINATION)).value;
    const latest = (await ask("previewBtcWithdrawal", 21_000, DESTINATION)).value;
    expect((await ask("confirm", replaced.id)).error.code).toBe("preview_expired");

    vi.spyOn(Date, "now").mockReturnValue(latest.expiresAt);
    expect((await ask("confirm", latest.id)).error.code).toBe("preview_expired");
    vi.mocked(Date.now).mockRestore();

    await vault("setActiveAccount", "other");
    expect((await ask("confirm", latest.id)).ok).toBe(false);
    expect(bridge.sentTo("/admit")).toEqual([]);
  });

  it("refuses a window opened for a site's request that hasn't passed its caps", async () => {
    const { send, ask, pendingRequestsStore } = await boot();
    const bridge = fakeBridge();
    const { value } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    vi.spyOn(pendingRequestsStore, "list").mockResolvedValue([{ id: "r", type: "SIGN_MESSAGE", approvalTabId: 7 }] as never);
    const answer = await send({ type: "PRIME_FUND", method: "confirm", args: [value.id] }, { ...PAGE, tab: { id: 7, windowId: 1 } });
    expect(answer.ok).toBe(false);
    expect(bridge.sentTo("/admit")).toEqual([]);
  });
});

describe("locking", () => {
  it("drops the preview", async () => {
    const { ask, vault, keystore } = await boot();
    const bridge = fakeBridge();
    const { value } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    await vault("lock");
    expect((await ask("confirm", value.id)).error.code).toBe("locked");
    await keystore.unlock(PASSWORD);
    expect((await ask("confirm", value.id)).error.code).toBe("preview_expired");
    expect(bridge.sentTo("/admit")).toEqual([]);
  });

  it("stops a deposit that was confirmed but not sent yet", async () => {
    const { ask, vault } = await boot();
    const bridge = fakeBridge();
    const { value } = await ask("previewBtcDeposit", 20_000);
    const recheck = gate(() => READYZ);
    bridge.handlers["/deposit/readyz"] = recheck.handler;
    const confirming = ask("confirm", value.id);
    await vi.waitFor(() => expect(recheck.reached).toHaveBeenCalled());
    await vault("lock");
    recheck.release();
    expect((await confirming).error.code).toBe("locked");
    expect(bridge.sentTo("/btc/tx")).toEqual([]);
  });

  it("doesn't keep a preview that was being made", async () => {
    const { ask, vault } = await boot();
    const bridge = fakeBridge();
    const build = bridge.handlers["/v1/withdrawals/build"]!;
    const slow = gate(() => null);
    bridge.handlers["/v1/withdrawals/build"] = async (body, init) => (await slow.handler(), build(body, init));
    const previewing = ask("previewBtcWithdrawal", 20_000, DESTINATION);
    await vi.waitFor(() => expect(slow.reached).toHaveBeenCalled());
    await vault("lock");
    slow.release();
    expect((await previewing).error.code).toBe("locked");
  });
});

describe("aUSD session", () => {
  const signedIn = async () => {
    const worker = await boot();
    const bridge = fakeBridge();
    expect(await worker.ask("ausdDepositAddress", 1, "wallet")).toEqual({ ok: true, value: `0x${"ab".repeat(20)}` });
    expect((await worker.ask("ausdDeposits", 1)).ok).toBe(true);
    return { ...worker, bridge };
  };

  it("signs in with a checked challenge and keeps the token in the worker", async () => {
    // Both the fake bridge and the signature check use the challenge's issuance second.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { ask, bridge, sendToTab } = await signedIn();
    const { signature } = bridge.sentTo("/auth/sessions")[0]!.body;
    expect(ecc.verifySchnorr(bip322TaprootDigest(btcAddress, challengeText(USER_HEX)), hexToBytes(outputKeyHex), hexToBytes(signature))).toBe(true);
    expect(bridge.sentTo("/deposit/1")[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);

    const answers = [await ask("ausdDepositAddress", 1, "perps"), await ask("ausdDeposits", 1), await ask("ausdStatus")];
    expect(bridge.sentTo("/auth/sessions")).toHaveLength(1);
    const visible = JSON.stringify([answers, sendToTab.mock.calls, storage.local.data, storage.session.data]);
    expect(visible).not.toContain(TOKEN);
    expect(visible).not.toContain(signature);
    // Only the bridge itself is ever sent the token.
    const receivers = bridge.calls.filter((c) => c.headers.authorization?.includes(TOKEN)).map((c) => c.url);
    expect(receivers.filter((url) => !url.startsWith("https://app.arch.network/api/ausd-bridge/"))).toEqual([]);
  });

  it.each([
    ["the user locks", ({ vault }: Awaited<ReturnType<typeof signedIn>>) => vault("lock")],
    ["the auto-lock alarm fires", ({ runAlarm, keystore }: Awaited<ReturnType<typeof signedIn>>) => {
      runAlarm("arch-wallet-auto-lock");
      return vi.waitFor(async () => expect(await keystore.isUnlocked()).toBe(false));
    }],
    ["the keystore locks by itself", ({ keystore }: Awaited<ReturnType<typeof signedIn>>) => keystore.lock()],
  ])("is gone once %s", async (_name, lock) => {
    const worker = await signedIn();
    await lock(worker);
    await worker.keystore.unlock(PASSWORD);
    expect((await worker.ask("ausdDeposits", 1)).error.code).toBe("signin_required");
  });

  it("is gone after switching account, even when switching back", async () => {
    const { ask, vault } = await signedIn();
    await vault("setActiveAccount", "other");
    await vault("setActiveAccount", "seed");
    expect((await ask("ausdDeposits", 1)).error.code).toBe("signin_required");
  });

  it("isn't revived by a sign-in that was under way when the wallet locked", async () => {
    const { ask, vault, keystore } = await boot();
    const bridge = fakeBridge();
    const sessions = bridge.handlers["/auth/sessions"]!;
    const slow = gate(() => null);
    bridge.handlers["/auth/sessions"] = async (body, init) => (await slow.handler(), sessions(body, init));
    const signingIn = ask("ausdDepositAddress", 1, "wallet");
    await vi.waitFor(() => expect(slow.reached).toHaveBeenCalled());
    await vault("lock");
    await keystore.unlock(PASSWORD);
    slow.release();
    expect((await signingIn).error.code).toBe("locked");
    expect((await ask("ausdDeposits", 1)).error.code).toBe("signin_required");
  });

  it("is forgotten when the bridge refuses the token", async () => {
    const { ask, bridge } = await signedIn();
    bridge.handlers["/deposits?route_id=1&limit=20"] = failure(401, {});
    expect((await ask("ausdDeposits", 1)).error.code).toBe("signin_required");
    const calls = bridge.calls.length;
    expect((await ask("ausdDeposits", 1)).error.code).toBe("signin_required");
    expect(bridge.calls).toHaveLength(calls);
  });

  const now = Math.floor(Date.now() / 1000);
  it.each([
    ["for another key", challengeText("bb".repeat(32))],
    ["for another service", challengeText(USER_HEX).replace("ausd-user-api", "other")],
    ["for another program", challengeText(USER_HEX).replace("d14535", "e14535")],
    ["with extra text", `${challengeText(USER_HEX)}\nTransfer: all`],
    ["that has expired", challengeText(USER_HEX, now - 600)],
    ["from the future", challengeText(USER_HEX, now + 600)],
    ["that lasts too long", challengeText(USER_HEX, now).replace(String(now + 300), String(now + 9000))],
    ["that is really an Arch transaction hash", "ab".repeat(32)],
  ])("won't sign a challenge %s", async (_name, message) => {
    const { ask } = await boot();
    const bridge = fakeBridge({ "/auth/challenges": () => ({ challenge_token: "c", message }) });
    expect((await ask("ausdDepositAddress", 1, "wallet")).error.code).toBe("unverified_response");
    expect(bridge.sentTo("/auth/sessions")).toEqual([]);
  });

  it("only offers USDC routes it knows, and refuses odd addresses", async () => {
    const { ask } = await boot();
    const bridge = fakeBridge();
    const config = bridge.handlers["/ausd-bridge/config"]!(undefined, {}) as any;
    bridge.handlers["/ausd-bridge/config"] = () => ({
      ...config, routes: [config.routes[1], { ...config.routes[0], source_asset: `eip155:1/erc20:0x${"cc".repeat(20)}` }],
    });
    expect((await ask("ausdStatus")).value.routes.map((r: { routeId: number }) => r.routeId)).toEqual([19]);
    expect((await ask("ausdDepositAddress", 1, "wallet")).error.code).toBe("rejected");

    bridge.handlers["/ausd-bridge/deposit/19"] = () => ({ route_id: 19, destination: "wallet", address: "ab".repeat(20) });
    expect((await ask("ausdDepositAddress", 19, "wallet")).error.code).toBe("unverified_response");
  });
});

describe("linked wallets", () => {
  it("rejects a signature by another key before using it", async () => {
    const { ask, sendToTab } = await boot({
      accounts: [{ ...seedAccount, kind: "external", authMethod: "external", externalProvider: "xverse" } as WalletAccount],
    });
    const bridge = fakeBridge();
    sendToTab.mockResolvedValue({ success: true, data: { signature: "5c".repeat(64) } });
    const { value } = await ask("previewBtcWithdrawal", 20_000, DESTINATION);
    expect((await ask("confirm", value.id)).error.code).toBe("signing_failed");
    expect(bridge.sentTo("/admit")).toEqual([]);
  }, MINUTE);
});
