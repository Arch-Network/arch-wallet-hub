import * as bitcoin from "bitcoinjs-lib";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

import {
  ACCOUNT,
  approvalFor,
  ARCH_RECIPIENT,
  call,
  DAPP_ORIGIN,
  HOLDINGS,
  settled,
  walletState,
  type SitePermissions,
} from "./dapp-fixtures";
import { FakeHub, utxoTxid } from "./fake-hub";
import { callVault, EXTENSION_DIR, extensionId, launchExtension, openDapp, PASSWORD, writeKeystore } from "./harness";

const ARCH = 1_000_000_000;
const OTHER_BTC = "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m";
const HASH = "ab".repeat(32);

test.describe("Daily spend caps", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;
  let popup: Page;
  let hub: FakeHub;

  const seed = (site: SitePermissions) => writeKeystore(popup, walletState(site), true);
  const transfer = (dapp: Page, arch: number) =>
    approvalFor(context, () => call(dapp, "sendTransfer", { to: ARCH_RECIPIENT, lamports: String(arch * ARCH) }));
  const approve = (approval: Page) => approval.getByRole("button", { name: "Approve" });
  /** A message to the service worker from an extension page, past anything the page's own code checks. */
  const send = (page: Page, message: object) => page.evaluate((m) => chrome.runtime.sendMessage(m), message);
  const requestIdOf = (approval: Page) => new URL(approval.url()).hash.split("/").pop()!;

  test.beforeEach(async () => {
    context = await launchExtension();
    hub = new FakeHub(HOLDINGS);
    await hub.install(context);
    popup = await context.newPage();
    await popup.goto(`chrome-extension://${await extensionId(context)}/popup.html#/dashboard`);
  });

  test.afterEach(async () => {
    await context.close();
  });

  test("a transfer under the cap is sent and counted; the next says why it's blocked until the cap is raised", async () => {
    await seed({ spendingLimitSatsPerDay: 2 * ARCH });
    const dapp = await openDapp(context);

    await approve(await transfer(dapp, 1.5)).click();
    await settled(dapp).toMatchObject({ value: { txid: "cd".repeat(32) } });
    expect(hub.transfers.map((t) => t.lamports)).toEqual([String(1.5 * ARCH)]);

    const blocked = await transfer(dapp, 1);
    await expect(blocked.getByRole("alert")).toContainText(
      "This request is for 1 ARCH; 1.5 ARCH of the 2 ARCH cap was approved in the last 24 hours.",
    );
    await expect(blocked.getByRole("alert")).toContainText("Settings → Connected Sites");
    await expect(approve(blocked)).toBeDisabled();

    await popup.bringToFront();
    await popup.goto(popup.url().replace(/#.*/, "#/settings/sites"));
    await popup.reload();
    await popup.getByRole("button", { name: "Manage", exact: true }).click();
    const cap = popup.getByRole("form", { name: "Daily ARCH spend cap" });
    await cap.getByLabel("Daily ARCH spend cap").fill("3");
    await cap.getByRole("button", { name: "Save", exact: true }).click();
    await cap.getByLabel("Wallet password").fill("not the password");
    await cap.getByRole("button", { name: "Save cap" }).click();
    await expect(cap.getByRole("alert")).toHaveText("Incorrect password");
    await expect(approve(blocked)).toBeDisabled();

    await cap.getByLabel("Wallet password").fill(PASSWORD);
    await cap.getByRole("button", { name: "Save cap" }).click();
    await expect(cap.getByRole("button", { name: "Saved" })).toBeVisible();

    await expect(approve(blocked)).toBeEnabled();
    await approve(blocked).click();
    await settled(dapp).toMatchObject({ value: { txid: "cd".repeat(32) } });
    expect(hub.transfers).toHaveLength(2);
  });

  test("the service worker refuses a transfer over the cap from a page that skips its own checks", async () => {
    await seed({ spendingLimitSatsPerDay: ARCH });
    const dapp = await openDapp(context);
    const approval = await transfer(dapp, 1.5);
    await expect(approval.getByRole("alert")).toBeVisible();

    const requestId = requestIdOf(approval);
    const claimId = "forged";
    const claim = { type: "CLAIM_REQUEST", requestId, claimId };
    expect(await send(approval, { ...claim, submitting: false })).toEqual({ ok: true });
    for (const password of [[], [PASSWORD]]) {
      expect(await callVault(approval, "authorizeRequest", requestId, claimId, ...password)).toMatchObject({
        ok: true,
        value: { ok: false, code: "CAP_EXCEEDED", capAmount: String(ARCH), recentAmount: "0", requestedAmount: String(1.5 * ARCH) },
      });
    }
    expect(await callVault(approval, "signLocalArchPayload", ACCOUNT.id, ACCOUNT.btcAddress, HASH)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("hasn't passed the site's spend caps") },
    });
    expect(await send(approval, { ...claim, submitting: true })).toEqual({ ok: false, reason: "unauthorized" });
    expect(await send(approval, { type: "APPROVE_REQUEST", requestId, claimId, result: { txid: "forged" } })).toMatchObject({
      ok: false,
    });

    expect(await dapp.evaluate(() => (window as any).__result)).toBeUndefined();

    // Neither can a page lift the cap without the password, by any route.
    const lifted = { spendingLimitSatsPerDay: 100 * ARCH };
    expect(await callVault(popup, "setSiteSpendingCaps", DAPP_ORIGIN, lifted, "wrong")).toMatchObject({ ok: false });
    await callVault(popup, "setSitePermissions", DAPP_ORIGIN, lifted);
    await callVault(popup, "disconnectSite", DAPP_ORIGIN);
    await callVault(popup, "connectSite", DAPP_ORIGIN, {
      origin: DAPP_ORIGIN,
      connectedAt: 1,
      accountId: ACCOUNT.id,
      permissions: { readState: true, ...lifted },
    });
    expect(await callVault(popup, "getSitePermissions", DAPP_ORIGIN)).toMatchObject({
      value: { spendingLimitSatsPerDay: ARCH },
    });

    expect(hub.created).toEqual([]);
  });

  test("two transfers approved at once can't both fit under a cap they exceed together", async () => {
    await seed({ spendingLimitSatsPerDay: 2 * ARCH });
    const dapps = [await openDapp(context), await openDapp(context)];
    const approvals = [await transfer(dapps[0], 1.5), await transfer(dapps[1], 1.5)];
    for (const approval of approvals) await expect(approve(approval)).toBeEnabled();

    await Promise.all(approvals.map((approval) => approve(approval).evaluate((b: HTMLButtonElement) => b.click())));

    const result = (dapp: Page) => dapp.evaluate(() => (window as any).__result);
    await expect.poll(async () => (await Promise.all(dapps.map(result))).filter(Boolean)).toHaveLength(1);
    const refused = approvals[(await result(dapps[0])) ? 1 : 0];
    await expect(refused.getByRole("alert")).toContainText("Over this site's daily ARCH spend cap");
    await expect(approve(refused)).toBeDisabled();
    expect(hub.transfers).toHaveLength(1);
    expect(hub.created).toHaveLength(1);
  });

  test("a token transfer from a capped site needs the wallet password", async () => {
    await seed({ spendingLimitSatsPerDay: 100 * ARCH });
    const dapp = await openDapp(context);
    const approval = await approvalFor(context, () =>
      call(dapp, "sendTokenTransfer", { mint: ARCH_RECIPIENT, to: ARCH_RECIPIENT, amount: "5" }),
    );
    await expect(approval.getByRole("alert").first()).toContainText("can't measure this token transfer");
    await expect(approve(approval)).toBeDisabled();
    await approval.getByLabel("Wallet password").fill("not the password");
    await approve(approval).click();
    await expect(approval.getByText("Incorrect password")).toBeVisible();
    expect(hub.refused).toEqual([]);

    // The Hub stand-in builds no token transfers: being asked for one shows that the password let it through.
    await approval.getByLabel("Wallet password").fill(PASSWORD);
    await approve(approval).click();
    await expect.poll(() => hub.refused).toContainEqual(
      expect.stringContaining("Unexpected action arch.token_transfer"),
    );
  });

  test("a blind signature for a capped site needs the wallet password", async () => {
    await seed({ btcSpendingLimitSatsPerDay: 1_000_000 });
    const dapp = await openDapp(context);
    const approval = await approvalFor(context, () =>
      dapp.evaluate(() => {
        const w = window as any;
        w.arch
          .signArchMessageHash(new Uint8Array(32).fill(0xab))
          .then((value: unknown) => (w.__result = { value }));
      }),
    );
    await approval.getByRole("group", { name: "Blind signing warning" }).getByRole("checkbox").check();
    const sign = approval.getByRole("button", { name: "Sign anyway" });
    await expect(approval.getByRole("alert")).toContainText("can't read what this signature authorizes");
    await expect(sign).toBeDisabled();

    await approval.getByLabel("Wallet password").fill(PASSWORD);
    await sign.click();
    await settled(dapp).toEqual({ value: { signature64Hex: expect.stringMatching(/^[0-9a-f]{128}$/) } });
  });

  test("Bitcoin transactions count what leaves the wallet, fee included", async () => {
    await seed({ btcSpendingLimitSatsPerDay: 10_000 });
    const dapp = await openDapp(context);
    const network = bitcoin.networks.testnet;
    const psbt = new bitcoin.Psbt({ network });
    psbt.addInput({
      hash: utxoTxid(ACCOUNT.btcAddress),
      index: 0,
      witnessUtxo: { script: bitcoin.address.toOutputScript(ACCOUNT.btcAddress, network), value: 100_000n },
    });
    psbt.addOutput({ address: OTHER_BTC, value: 5_000n });
    psbt.addOutput({ address: ACCOUNT.btcAddress, value: 94_000n });
    const signPsbt = () =>
      approvalFor(context, () =>
        dapp.evaluate((psbt) => {
          const w = window as any;
          w.__result = undefined;
          w.bitcoinArch.signPsbt({ psbt }).then(
            (value: unknown) => (w.__result = { value }),
            (error: Error) => (w.__result = { error: error.message }),
          );
        }, psbt.toBase64()),
      );

    await approve(await signPsbt()).click();
    await settled(dapp).toMatchObject({ value: expect.anything() });

    const second = await signPsbt();
    await expect(second.getByRole("alert")).toContainText(
      "This request is for 0.00006 BTC; 0.00006 BTC of the 0.0001 BTC cap was approved",
    );
    await expect(approve(second)).toBeDisabled();
  });
});
