/** Which Hub user each wallet signs in as. */
import { expect, it, vi } from "vitest";

vi.mock("../../state/wallet-store", () => ({ walletStore: { getInstallId: async () => "install-1" } }));
vi.mock("../indexer", () => ({ invalidateIndexerCache: vi.fn() }));

import { hubUserIdForAccount } from "../sdk";
import type { WalletAccount } from "../../state/types";

const wallet = { kind: "turnkey", authMethod: "email", btcAddress: "tb1p-a" } as WalletAccount;

it.each([
  ["an email wallet as the install's user", wallet, "install-1"],
  ["a Google wallet as the user the Hub gave it", { ...wallet, signInProvider: "google", hubUserId: "usr_1" }, "usr_1"],
  ["a seed wallet as its address's user", { ...wallet, kind: "local", authMethod: "seed" }, "install-1:tb1p-a"],
])("signs in %s", async (_name, account, expected) => {
  expect(await hubUserIdForAccount(account as WalletAccount)).toBe(expected);
});
