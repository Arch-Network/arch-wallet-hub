import * as bitcoin from "bitcoinjs-lib";
import { test, expect, type BrowserContext } from "@playwright/test";
import { existsSync } from "node:fs";

import { ACCOUNT, approvalFor, HOLDINGS, settled, walletState } from "./dapp-fixtures";
import { FakeHub, utxoTxid } from "./fake-hub";
import { EXTENSION_DIR, extensionId, launchExtension, openDapp, writeKeystore } from "./harness";

const OTHER_BTC = "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m";
const INSCRIPTION = `${"5e".repeat(32)}i0`;

test.describe("Inscriptions and runes in dapp PSBTs", () => {
  test.skip(
    !existsSync(EXTENSION_DIR) && !process.env.CI,
    `Run "npm run build" before E2E tests: ${EXTENSION_DIR}`,
  );

  let context: BrowserContext;

  test.afterEach(async () => {
    await context?.close();
  });

  test("are listed and need an acknowledgement before signing", async () => {
    context = await launchExtension();
    const hub = new FakeHub(HOLDINGS);
    hub.utxoAssets = { inscriptions: [{ id: INSCRIPTION }], runes: [{ rune_id: "840000:3", spaced_name: "DOG", amount: "250" }] };
    hub.runeBalances = [{ rune_id: "840000:3", spaced_name: "DOG", amount: "250", divisibility: 2 }];
    await hub.install(context);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${await extensionId(context)}/popup.html#/dashboard`);
    await writeKeystore(popup, walletState({}), true);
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

    const approval = await approvalFor(context, () =>
      dapp.evaluate((psbt) => {
        const w = window as any;
        w.__result = undefined;
        w.bitcoinArch.signPsbt({ psbt }).then(
          (value: unknown) => (w.__result = { value }),
          (error: Error) => (w.__result = { error: error.message }),
        );
      }, psbt.toBase64()),
    );

    const notice = approval.getByRole("group", { name: "Inscriptions and runes in this transaction" });
    await expect(notice).toContainText(INSCRIPTION);
    await expect(notice).toContainText("2.5 DOG");
    const approve = approval.getByRole("button", { name: "Approve" });
    await expect(approve).toBeDisabled();

    await notice.getByRole("checkbox").check();
    await approve.click();
    await settled(dapp).toMatchObject({ value: expect.anything() });
  });
});
