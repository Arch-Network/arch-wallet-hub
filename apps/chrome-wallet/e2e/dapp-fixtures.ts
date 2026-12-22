/** A recovery-phrase wallet connected to the E2E dapp, and the dapp's side of a request. */
import { expect, type BrowserContext, type Page } from "@playwright/test";

import { HUB_URL } from "./fake-hub";

export const DAPP_ORIGIN = "https://e2e-dapp.test";
export const ACCOUNT = {
  id: "seed-account",
  label: "Seed Wallet",
  btcAddress: "tb1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqlqt9zj",
  publicKeyHex: "0255355ca83c973f1d97ce0e3843c85d78905af16b4dc531bc488e57212d230116",
  archAddress: "6jcrBGv1Nie81u3CoH3E2qYxrw7KCuAsdsyY5oitqou7",
  kind: "local",
  turnkeyResourceId: "",
  organizationId: "",
  authMethod: "seed",
  createdAt: 0,
};
export const ARCH_RECIPIENT = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
export const HOLDINGS = { [ACCOUNT.btcAddress]: 100_000, [ACCOUNT.archAddress]: 5_250_000_000 };

export type SitePermissions = {
  readState?: boolean;
  spendingLimitSatsPerDay?: number;
  btcSpendingLimitSatsPerDay?: number;
};

/** An unlocked testnet wallet; `site` connects the E2E dapp with those permissions. */
export function walletState(site?: SitePermissions) {
  return {
    schemaVersion: 5,
    initialized: true,
    locked: false,
    network: "testnet4",
    activeAccountId: ACCOUNT.id,
    accounts: [ACCOUNT],
    localSeeds: {
      [ACCOUNT.id]: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    },
    connectedSites: site
      ? {
          [DAPP_ORIGIN]: {
            origin: DAPP_ORIGIN,
            connectedAt: 0,
            accountId: ACCOUNT.id,
            permissions: { readState: true, signMessage: false, sendTransfer: false, signPsbt: false, ...site },
          },
        }
      : {},
    hubBaseUrl: HUB_URL,
    hubApiKey: "e2e-key",
    indexerBaseUrl: "",
    indexerApiKey: "",
    openAs: "popup",
    recentRecipients: [],
    contacts: [],
    autoLockMinutes: 15,
    sentryOptIn: false,
    debugMode: false,
  };
}

/** Call a provider method; its settled result is read with {@link settled}. */
export function call(dapp: Page, method: string, ...args: unknown[]): Promise<void> {
  return dapp.evaluate(
    ({ method, args }) => {
      const w = window as any;
      w.__result = undefined;
      w.arch[method](...args).then(
        (value: unknown) => (w.__result = { value }),
        (error: Error) => (w.__result = { error: error.message }),
      );
    },
    { method, args },
  );
}
export const settled = (dapp: Page) => expect.poll(() => dapp.evaluate(() => (window as any).__result));

/** Have the dapp ask for something and return the approval window it opens. */
export async function approvalFor(context: BrowserContext, ask: () => Promise<unknown>): Promise<Page> {
  const opened = context.waitForEvent("page");
  await ask();
  const approval = await opened;
  await approval.waitForLoadState("domcontentloaded");
  return approval;
}
