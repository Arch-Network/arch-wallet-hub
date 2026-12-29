/**
 * Daily spend caps, enforced by the real service worker. Every request
 * here is approved by sending the worker's messages directly, without the
 * Approve page, so a page that skips its own checks is what's tested.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Instruction, SanitizedMessageUtil, SystemInstruction } from "@arch-network/arch-sdk";
import * as bitcoin from "bitcoinjs-lib";
import bs58 from "bs58";
import { deriveLocalTaprootAccounts } from "../../crypto/local-seed";
import { stubExtensionStorage, stubWebLocks, walletAccount, walletState } from "../../state/__tests__/extension-realms";
import type { SiteSpendingCaps, WalletAccount } from "../../state/types";
import { archBytesHashHex } from "../../prime/arch-message";
import { encodeForMessage } from "../vault-rpc";
import { bootBackground, PASSWORD } from "./background-realm";

const PHRASE =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const KEYS = deriveLocalTaprootAccounts(PHRASE);
const OTHER = deriveLocalTaprootAccounts("legal winner thank year wave sausage worth useful legal winner thank yellow");
const HASH = "cd".repeat(32);
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = { type: "SEND_TOKEN_TRANSFER", payload: { mint: "m", to: "t", amount: "5" } };
const HASH_REQUEST = { type: "SIGN_ARCH_MESSAGE_HASH", payload: { messageHashHex: HASH } };
const PREVIEWED_REQUEST = {
  type: "SIGN_ARCH_MESSAGE_HASH",
  payload: { messageHashHex: archBytesHashHex(Uint8Array.of(1, 2)), messageHex: "0102" },
};
const hex = (text: string) => Buffer.from(text).toString("hex");

const seed: WalletAccount = {
  id: "local-1",
  label: "Seed",
  ...KEYS.testnet4,
  localKeys: KEYS,
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 1,
};

let storage: ReturnType<typeof stubExtensionStorage>;
let worker: Awaited<ReturnType<typeof bootBackground>>;

beforeAll(async () => {
  storage = stubExtensionStorage();
  stubWebLocks();
  worker = await bootBackground(
    walletState({
      accounts: [seed, walletAccount("b")],
      activeAccountId: seed.id,
      localSeeds: { [seed.id]: PHRASE },
      network: "testnet4",
    }),
  );
});
afterEach(() => vi.useRealTimers());

const vault = async (method: string, args: unknown[], approvalTabId?: number) =>
  worker.fromApprove({ type: "WALLET_VAULT", method, args }, approvalTabId);
/** A vault call that must succeed. */
const ask = async (method: string, ...args: unknown[]) => {
  const response = await vault(method, args);
  expect(response).toMatchObject({ ok: true });
  return response.value;
};
/** Everything the worker keeps encrypted. */
const stored = async () => (await worker.keystore.read()) as any;

let sites = 0;
/** A newly connected site, so tests don't see each other's spending. */
async function connect(caps?: SiteSpendingCaps) {
  const origin = `https://dapp-${++sites}.example`;
  const tab = { id: sites, url: `${origin}/`, title: "Dapp" };
  await ask("connectSite", origin, { origin, connectedAt: 1, accountId: seed.id });
  if (caps) await ask("setSiteSpendingCaps", origin, caps, PASSWORD);

  /** What the site asks for, and what a wallet page can do about it. */
  const request = async (type: string, payload: unknown) => {
    const { requestId } = await worker.send({ type, payload, id: "m" }, { id: "ext", tab });
    await vi.waitFor(async () => expect((await worker.pendingRequestsStore.get(requestId))?.approvalTabId).toBeDefined());
    const approvalTabId = (await worker.pendingRequestsStore.get(requestId))!.approvalTabId!;
    const claimId = crypto.randomUUID();
    const claim = (submitting = false) =>
      worker.fromApprove({ type: "CLAIM_REQUEST", requestId, claimId, submitting });
    return {
      id: requestId as string,
      approvalTabId,
      windowId: (await chrome.tabs.get(approvalTabId)).windowId,
      claim,
      authorize: (password?: string) =>
        vault("authorizeRequest", password === undefined ? [requestId, claimId] : [requestId, claimId, password]),
      signPayload: () => vault("signLocalArchPayload", [seed.id, seed.btcAddress, HASH], approvalTabId),
      release: () => worker.fromApprove({ type: "RELEASE_REQUEST", requestId, claimId }),
      answer: () => worker.fromApprove({ type: "APPROVE_REQUEST", requestId, claimId, result: { txid: "t" } }),
      reject: () => worker.fromApprove({ type: "REJECT_REQUEST", requestId }),
    };
  };
  const transfer = (lamports: string) => request("SEND_TRANSFER", { to: "t", lamports });
  /** Approve a transfer as far as the caps go. */
  const spend = async (lamports: string) => {
    const r = await transfer(lamports);
    await r.claim();
    return { ...r, decision: (await r.authorize()).value };
  };
  return { origin, tab, request, transfer, spend };
}

function psbt(outputs: Array<[string, number]>, opts: { inputOwner?: string; sighashType?: number } = {}): string {
  const network = bitcoin.networks.testnet;
  const p = new bitcoin.Psbt({ network });
  p.addInput({
    hash: "aa".repeat(32),
    index: 0,
    witnessUtxo: {
      script: bitcoin.address.toOutputScript(opts.inputOwner ?? KEYS.testnet4.btcAddress, network),
      value: 10_000n,
    },
    ...(opts.sighashType !== undefined && { sighashType: opts.sighashType }),
  });
  for (const [address, value] of outputs) p.addOutput({ address, value: BigInt(value) });
  return p.toBase64();
}
/** Pays 6,000 sats and a 1,000 sat fee; 3,000 come back. */
const spends7000 = () => psbt([[OTHER.testnet4.btcAddress, 6_000], [KEYS.testnet4.btcAddress, 3_000]]);

const OK = { ok: true };
const REFUSED_WITHOUT_CAP_CHECK = /hasn't passed the site's spend caps/;

describe("an ARCH cap", () => {
  it("lets a transfer under it through to the site, and counts it", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.spend("600");
    expect(r.decision).toEqual(OK);
    expect(await r.signPayload()).toMatchObject({ ok: true });
    expect(await r.claim(true)).toEqual(OK);
    expect(await r.answer()).toEqual(OK);
    expect(await worker.answerTo(r.id)).toEqual({ success: true, data: { txid: "t" } });

    expect((await site.spend("400")).decision).toEqual(OK);
    expect((await site.spend("1")).decision).toEqual({
      ok: false,
      code: "CAP_EXCEEDED",
      asset: "arch",
      capAmount: "1000",
      recentAmount: "1000",
      requestedAmount: "1",
    });
  });

  it("refuses to sign, submit or answer one over it, whatever a page sends", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.transfer("1001");

    expect((await r.signPayload()).error.message).toMatch(REFUSED_WITHOUT_CAP_CHECK);
    await r.claim();
    expect((await r.authorize()).value).toMatchObject({ ok: false, code: "CAP_EXCEEDED" });
    expect((await r.authorize(PASSWORD)).value).toMatchObject({ ok: false, code: "CAP_EXCEEDED" });

    expect((await r.signPayload()).error.message).toMatch(REFUSED_WITHOUT_CAP_CHECK);
    expect(await r.claim(true)).toEqual({ ok: false, reason: "unauthorized" });
    expect(await r.answer()).toMatchObject({ ok: false });
    expect(
      await worker.fromApprove({ type: "APPROVE_REQUEST", requestId: r.id, result: { txid: "forged" } }),
    ).toMatchObject({ ok: false });
    expect(await worker.pendingRequestsStore.get(r.id)).not.toBeNull();
  });

  it("keeps a linked wallet from signing for a refused request", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.transfer("1001");
    const sign = () =>
      worker.fromApprove(
        { type: "EXTERNAL_WALLET_REQUEST", request: { provider: "xverse", method: "signMessage", args: {} } },
        r.approvalTabId,
      );
    expect((await sign()).error).toMatch(REFUSED_WITHOUT_CAP_CHECK);

    const under = await site.spend("1");
    worker.sendToTab.mockResolvedValueOnce({ success: true, data: { signature: "s" } });
    expect(
      await worker.fromApprove(
        { type: "EXTERNAL_WALLET_REQUEST", request: { provider: "xverse", method: "signMessage", args: {} } },
        under.approvalTabId,
      ),
    ).toEqual({ success: true, data: { signature: "s" } });
    expect((await worker.pendingRequestsStore.get(under.id))!.inFlight).not.toHaveProperty("refundable");
  });

  it("isn't exceeded by requests approved at the same time", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const requests = await Promise.all(Array.from({ length: 6 }, () => site.transfer("400")));
    await Promise.all(requests.map((r) => r.claim()));
    const decisions = await Promise.all(requests.map(async (r) => (await r.authorize()).value));

    expect(decisions.filter((d) => d.ok)).toHaveLength(2);
    expect(decisions.filter((d) => !d.ok).map((d) => d.recentAmount)).toEqual(Array(4).fill("800"));
  });

  it("counts a request once, however often it is approved", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.spend("600");
    expect((await Promise.all([r.authorize(), r.authorize()])).map((a) => a.value)).toEqual([OK, OK]);
    await r.signPayload();
    await r.release();
    await r.claim();
    expect((await r.authorize()).value).toEqual(OK);
    expect((await site.spend("400")).decision).toEqual(OK);
  });

  it("counts for 24 hours", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    await site.spend("1000");
    vi.setSystemTime(start + DAY - 1000);
    expect((await site.spend("1000")).decision).toMatchObject({ code: "CAP_EXCEEDED" });
    vi.setSystemTime(start + DAY);
    expect((await site.spend("1000")).decision).toEqual(OK);
  });

  it("of zero blocks every transfer", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 0 });
    expect((await site.spend("1")).decision).toMatchObject({ code: "CAP_EXCEEDED", capAmount: "0" });
  });

  it("covers what was spent before it was set", async () => {
    const site = await connect();
    expect((await site.spend("900")).decision).toEqual(OK);
    await ask("setSiteSpendingCaps", site.origin, { spendingLimitSatsPerDay: 1000 }, PASSWORD);
    expect((await site.spend("200")).decision).toMatchObject({ code: "CAP_EXCEEDED", recentAmount: "900" });
  });

  it("refuses when the ledger can't be saved", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.transfer("1");
    await r.claim();
    storage.local.area.set.mockRejectedValueOnce(new Error("QUOTA_BYTES exceeded"));
    expect(await r.authorize()).toMatchObject({ ok: false, error: { message: "QUOTA_BYTES exceeded" } });
    expect(await r.claim(true)).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("refuses a request from a site that isn't connected to the active account", async () => {
    const site = await connect();
    const r = await site.transfer("1");
    await r.claim();
    await ask("setActiveAccount", "b");
    expect((await r.authorize()).value).toMatchObject({ code: "REQUEST_REFUSED", reason: expect.stringMatching(/Seed/) });
    await ask("setActiveAccount", seed.id);
  });
});

describe("an ARCH transaction the site built itself", () => {
  const me = bs58.decode(KEYS.mainnet.archAddress);
  const friend = new Uint8Array(32).fill(8);
  const built = (...instructions: Instruction[]) => {
    const message = SanitizedMessageUtil.createSanitizedMessage(instructions, me, new Uint8Array(32).fill(0xbb));
    if (typeof message === "string") throw new Error(message);
    const bytes = SanitizedMessageUtil.serialize(message);
    return { messageHashHex: archBytesHashHex(bytes), messageHex: Buffer.from(bytes).toString("hex") };
  };
  const send = (lamports: bigint) => built(SystemInstruction.transfer(me, friend, lamports));
  const authorize = async (site: Awaited<ReturnType<typeof connect>>, payload: object) => {
    const r = await site.request("SIGN_ARCH_MESSAGE_HASH", payload);
    await r.claim();
    return (await r.authorize()).value;
  };

  it("counts what it sends and its fee, together with transfers", async () => {
    await ask("setNetwork", "mainnet");
    try {
      const site = await connect({ spendingLimitSatsPerDay: 20_000 });
      expect(await authorize(site, send(4_000n))).toEqual(OK);
      expect((await site.spend("6000")).decision).toEqual(OK);
      expect(await authorize(site, send(1n))).toMatchObject({
        code: "CAP_EXCEEDED",
        asset: "arch",
        recentAmount: "15000",
        requestedAmount: "5001",
      });
      // It can't spend Bitcoin.
      expect(await authorize(await connect({ btcSpendingLimitSatsPerDay: 0 }), send(1n))).toEqual(OK);
    } finally {
      await ask("setNetwork", "testnet4");
    }
  });

  it("needs the password when it does more than send ARCH, or on Testnet", async () => {
    const password = { ok: false, code: "PASSWORD_REQUIRED", kind: "arch-tx" };
    const caps = { spendingLimitSatsPerDay: 1_000_000 };
    expect(await authorize(await connect(caps), send(1n))).toEqual(password);
    await ask("setNetwork", "mainnet");
    try {
      const more = built(SystemInstruction.transfer(me, friend, 1n), SystemInstruction.assign(me, friend));
      expect(await authorize(await connect(caps), more)).toEqual(password);
    } finally {
      await ask("setNetwork", "testnet4");
    }
  });
});

describe("a spend that never happened", () => {
  it.each(["release", "reject"] as const)("is given back on %s, unless something was signed", async (undo) => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    await (await site.spend("1000"))[undo]();
    const signed = await site.spend("1000");
    expect(signed.decision).toEqual(OK);
    await signed.signPayload();
    await signed[undo]();
    expect((await site.spend("1000")).decision).toMatchObject({ code: "CAP_EXCEEDED" });
  });

  it("is given back when the window closes", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.spend("1000");
    await worker.closeWindow(r.windowId);
    expect((await site.spend("1000")).decision).toEqual(OK);
  });

  it("isn't given back once it was submitted", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.spend("1000");
    await r.claim(true);
    await worker.closeWindow(r.windowId);
    expect((await site.spend("1000")).decision).toMatchObject({ code: "CAP_EXCEEDED" });
  });

  it("isn't signed for after the request was closed", async () => {
    const site = await connect();
    const r = await site.spend("1");
    // Close after authorization but before the worker can commit the signature.
    const store = worker.pendingRequestsStore;
    const markSigned = store.markSigned.bind(store);
    const commit = vi.spyOn(store, "markSigned").mockImplementationOnce(async (id, claimId) => {
      await worker.closeWindow(r.windowId);
      return markSigned(id, claimId);
    });
    try {
      expect(await r.signPayload()).toMatchObject({ ok: false });
      expect(commit).toHaveBeenCalledOnce();
    } finally {
      commit.mockRestore();
    }
  });
});

describe("what the caps can't measure", () => {
  const unreadable: Array<[string, string, { type: string; payload: unknown }]> = [
    ["a token transfer", "token", TOKEN],
    ["an Arch transaction hash", "blind", HASH_REQUEST],
    ["a previewed Arch transaction", "arch-tx", PREVIEWED_REQUEST],
    ["a hash passed off as a message", "blind", { type: "SIGN_MESSAGE", payload: { message: hex(HASH) } }],
    ["a message of raw bytes", "blind", { type: "SIGN_MESSAGE", payload: { message: "00ff00ff" } }],
    [
      "a PSBT with someone else's input",
      "psbt",
      { type: "SIGN_PSBT", payload: { psbt: psbt([[OTHER.testnet4.btcAddress, 9_000]], { inputOwner: OTHER.testnet4.btcAddress }) } },
    ],
  ];

  for (const caps of [{ spendingLimitSatsPerDay: 1000 }, { btcSpendingLimitSatsPerDay: 1000 }] as SiteSpendingCaps[]) {
    it.each(unreadable)(`needs the password with ${Object.keys(caps)[0]}: %s`, async (_name, kind, { type, payload }) => {
      const site = await connect(caps);
      const r = await site.request(type, payload);
      await r.claim();
      expect((await r.authorize()).value).toEqual({ ok: false, code: "PASSWORD_REQUIRED", kind });
      expect((await r.signPayload()).error.message).toMatch(REFUSED_WITHOUT_CAP_CHECK);
      expect(await r.authorize("wrong horse")).toMatchObject({ ok: false, error: { name: "WrongPasswordError" } });
      expect(await r.authorize("")).toMatchObject({ ok: false, error: { name: "WrongPasswordError" } });
      expect(await r.answer()).toMatchObject({ ok: false });

      expect((await r.authorize(PASSWORD)).value).toEqual(OK);
      expect(await r.answer()).toEqual(OK);
    });
  }

  it.each(unreadable)("goes through without a cap: %s", async (_name, _kind, { type, payload }) => {
    const site = await connect();
    const r = await site.request(type, payload);
    await r.claim();
    expect((await r.authorize()).value).toEqual(OK);
  });

  it("a password for one request says nothing about the next", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    for (const password of [PASSWORD, undefined]) {
      const r = await site.request(TOKEN.type, TOKEN.payload);
      await r.claim();
      expect((await r.authorize(password)).value.ok).toBe(password !== undefined);
    }
  });

  it("a readable message spends nothing", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 0, btcSpendingLimitSatsPerDay: 0 });
    const r = await site.request("SIGN_MESSAGE", { message: hex("Sign in to the dapp") });
    await r.claim();
    expect((await r.authorize()).value).toEqual(OK);
  });
});

describe("a Bitcoin cap", () => {
  const authorize = async (site: Awaited<ReturnType<typeof connect>>, encoded: string) => {
    const r = await site.request("SIGN_PSBT", { psbt: encoded });
    await r.claim();
    return (await r.authorize()).value;
  };

  it("counts what leaves the wallet: the payment and the fee, not the change", async () => {
    const site = await connect({ btcSpendingLimitSatsPerDay: 14_000 });
    expect(await authorize(site, spends7000())).toEqual(OK);
    expect(await authorize(site, spends7000())).toEqual(OK);
    expect(await authorize(site, spends7000())).toMatchObject({
      code: "CAP_EXCEEDED",
      asset: "btc",
      recentAmount: "14000",
      requestedAmount: "7000",
    });
  });

  it("is separate from the ARCH cap", async () => {
    const site = await connect({ btcSpendingLimitSatsPerDay: 7_000 });
    expect((await site.spend("999999")).decision).toEqual(OK);
    expect(await authorize(site, spends7000())).toEqual(OK);
  });

  it.each([
    ["can't be decoded", "not a psbt"],
    ["asks for another sighash type", psbt([[OTHER.testnet4.btcAddress, 6_000]], { sighashType: 0x83 })],
  ])("a PSBT that %s is refused, with or without a cap or password", async (_name, encoded) => {
    for (const caps of [undefined, { btcSpendingLimitSatsPerDay: 1_000_000 }]) {
      const site = await connect(caps);
      const r = await site.request("SIGN_PSBT", { psbt: encoded });
      await r.claim();
      expect((await r.authorize(PASSWORD)).value).toMatchObject({ code: "REQUEST_REFUSED" });
    }
  });

  it("counts mainnet and testnet separately", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    await site.spend("1000");
    await ask("setNetwork", "mainnet");
    expect((await site.spend("1000")).decision).toEqual(OK);
    expect((await site.spend("1")).decision).toMatchObject({ code: "CAP_EXCEEDED" });
    await ask("setNetwork", "testnet4");
  });
});

describe("changing a cap", () => {
  const capsOf = async (origin: string) => {
    const { spendingLimitSatsPerDay, btcSpendingLimitSatsPerDay } = await ask("getSitePermissions", origin);
    return [spendingLimitSatsPerDay, btcSpendingLimitSatsPerDay];
  };

  it.each([
    ["raising", 5000],
    ["removing", undefined],
  ])("%s one needs the password, and leaves the other alone", async (_name, cap) => {
    const site = await connect({ spendingLimitSatsPerDay: 1000, btcSpendingLimitSatsPerDay: 20 });
    const args = [site.origin, encodeForMessage({ spendingLimitSatsPerDay: cap })];
    for (const wrong of [["wrong horse"], [""], []]) {
      expect(await vault("setSiteSpendingCaps", [...args, ...wrong])).toMatchObject({ ok: false });
    }
    expect(await capsOf(site.origin)).toEqual([1000, 20]);

    await ask("setSiteSpendingCaps", ...args, PASSWORD);
    expect(await capsOf(site.origin)).toEqual([cap, 20]);
  });

  it("no other message changes one", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const permissions = { readState: true, sendTransfer: true, spendingLimitSatsPerDay: 9e9 };
    await ask("setSitePermissions", site.origin, permissions);
    await ask("setSitePermissions", site.origin, encodeForMessage({ spendingLimitSatsPerDay: undefined }));
    await ask("connectSite", site.origin, { origin: site.origin, connectedAt: 2, accountId: seed.id, permissions });
    await ask("disconnectSite", site.origin);
    await ask("connectSite", site.origin, { origin: site.origin, connectedAt: 3, accountId: seed.id, permissions });
    await worker.send({ type: "DISCONNECT", id: "d" }, { id: "ext", tab: site.tab });
    await ask("connectSite", site.origin, { origin: site.origin, connectedAt: 4, accountId: seed.id });

    expect((await capsOf(site.origin))[0]).toBe(1000);
    expect(await ask("getSitePermissions", site.origin)).toMatchObject({ sendTransfer: false });
  });

  it.each([-1, 1.5, 2 ** 53, "100", null])("refuses %s as a cap", async (cap) => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    expect(await vault("setSiteSpendingCaps", [site.origin, { spendingLimitSatsPerDay: cap }, PASSWORD])).toMatchObject({
      ok: false,
    });
    expect((await capsOf(site.origin))[0]).toBe(1000);
  });

  it("a stored cap that makes no sense refuses", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const state = await stored();
    state.connectedSites[site.origin].permissions.spendingLimitSatsPerDay = -5;
    await worker.keystore.write(state);
    expect((await site.spend("1")).decision).toEqual({ ok: false, code: "INVALID_CAP" });
  });
});

describe("the ledger", () => {
  it("is encrypted, and pages can't read it, change it or refund a claim", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    await site.spend("600");

    expect((await stored()).spendLedger.entries).toContainEqual(expect.objectContaining({ origin: site.origin, amount: "600" }));
    expect(JSON.stringify(storage.local.data)).not.toContain('"600"');
    expect(await ask("getState")).not.toHaveProperty("spendLedger");
    expect(await ask("requireUnlockedState")).not.toHaveProperty("spendLedger");
    expect(await vault("refundRequestSpend", ["c"])).toMatchObject({ ok: false, error: { message: "Not authorized" } });
  });

  it("can't be reached from a site", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const fromSite = (message: object) => worker.send(message, { id: "ext", tab: site.tab, url: site.tab.url });
    const r = await site.transfer("1001");
    for (const [method, args] of [
      ["setSiteSpendingCaps", [site.origin, {}, PASSWORD]],
      ["authorizeRequest", [r.id, "c"]],
      ["checkRequestSpend", [r.id]],
    ]) {
      expect(await fromSite({ type: "WALLET_VAULT", method, args })).toMatchObject({ ok: false });
    }
    expect(await fromSite({ type: "APPROVE_REQUEST", requestId: r.id })).toMatchObject({ ok: false });
  });

  it("ignores the unencrypted log of older builds once it has its own", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    await site.spend("1000");
    storage.local.data.arch_wallet_spend_log = [];
    expect((await site.spend("1")).decision).toMatchObject({ code: "CAP_EXCEEDED" });
  });

  it("starts from the log of an older build, even when only looked at", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const { spendLedger: _dropped, ...state } = await stored();
    await worker.keystore.write(state);
    const spent = { origin: site.origin, asset: "arch", network: "testnet4", amount: "900", ts: Date.now() };
    storage.local.data.arch_wallet_spend_log = [spent];

    const r = await site.transfer("200");
    expect(await ask("checkRequestSpend", r.id)).toMatchObject({ code: "CAP_EXCEEDED", recentAmount: "900" });
    expect(storage.local.data).not.toHaveProperty("arch_wallet_spend_log");
    expect((await stored()).spendLedger.entries).toEqual([spent]);
  });

  it("blocks capped sites for a day when it's damaged, and no others", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const [capped, free] = [await connect({ spendingLimitSatsPerDay: 1000 }), await connect()];
    await worker.keystore.write({ ...(await stored()), spendLedger: "garbage" });

    const r = await capped.transfer("1");
    expect(await ask("checkRequestSpend", r.id)).toEqual({ ok: false, code: "RECENT_SPEND_UNKNOWN" });
    expect((await free.spend("1")).decision).toEqual(OK);
    vi.setSystemTime(start + DAY + 1000);
    expect((await capped.spend("1")).decision).toEqual(OK);
    await worker.keystore.write({ ...(await stored()), spendLedger: undefined });
  });

  it("looking at a request doesn't count it", async () => {
    const site = await connect({ spendingLimitSatsPerDay: 1000 });
    const r = await site.transfer("1000");
    expect(await ask("checkRequestSpend", r.id)).toEqual(OK);
    expect(await ask("checkRequestSpend", r.id)).toEqual(OK);
    expect((await site.spend("1000")).decision).toEqual(OK);
    expect(await ask("checkRequestSpend", r.id)).toMatchObject({ code: "CAP_EXCEEDED" });
  });
});

it("a locked wallet authorizes nothing", async () => {
  const site = await connect();
  const r = await site.transfer("1");
  await worker.keystore.lock();
  await r.claim();
  expect(await r.authorize()).toMatchObject({ ok: false, error: { name: "KeystoreLockedError" } });
  await worker.keystore.unlock(PASSWORD);
});

describe("an Arch transaction sent with its hash", () => {
  it("never reaches the user when it isn't the one behind the hash", async () => {
    const { tab } = await connect();
    const { payload } = PREVIEWED_REQUEST;
    for (const messageHex of ["0103", "zz", 5, null]) {
      const answer = await worker.send(
        { type: "SIGN_ARCH_MESSAGE_HASH", payload: { ...payload, messageHex }, id: "m" },
        { id: "ext", tab },
      );
      expect(answer).toMatchObject({ success: false });
      expect(answer.error).toContain("SIGN_ARCH_MESSAGE_HASH refused");
      expect(answer.requestId).toBeUndefined();
    }
  });
});
