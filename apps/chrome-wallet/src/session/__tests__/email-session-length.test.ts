/** The session length email sign-in asks the Hub for, which refuses more than a day. */
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ autoLockMinutes: 60 }));
vi.mock("../../state/wallet-store", () => ({ walletStore: { requireUnlockedState: async () => state } }));

const { walletSessions } = await import("../wallet-sessions");

it.each([
  ["1 hour", 60, 3_600],
  ["1 day", 1_440, 86_400],
  ["more than Settings offers", 10_080, 86_400],
])("follows an auto-lock of %s, up to a day", async (_name, minutes, seconds) => {
  state.autoLockMinutes = minutes;
  expect(await walletSessions.emailSessionTtlSeconds()).toBe(seconds);
});
