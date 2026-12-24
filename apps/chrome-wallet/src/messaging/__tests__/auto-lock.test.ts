/** When the real service worker locks the wallet by itself, for a short and a long auto-lock setting. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubExtensionStorage, stubWebLocks, walletState } from "../../state/__tests__/extension-realms";
import { bootBackground, PASSWORD } from "./background-realm";

const ALARM = "arch-wallet-auto-lock";
const MINUTE = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

beforeEach(() => {
  stubExtensionStorage();
  stubWebLocks();
});
afterEach(() => vi.useRealTimers());

async function boot(autoLockMinutes: number) {
  const worker = await bootBackground(walletState({ autoLockMinutes }));
  await worker.vault("lock");
  await worker.vault("unlock", PASSWORD);
  await vi.waitFor(() => expect(worker.alarmDue(ALARM)).toBeDefined());
  return worker;
}

function sleepFor(minutes: number): void {
  const wake = Date.now() + minutes * MINUTE;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(wake);
}

describe("locking the screen", () => {
  it.each([HOUR, 4 * HOUR])("locks a wallet set to %i minutes", async (minutes) => {
    const worker = await boot(minutes);
    await worker.idleState("locked");
    expect(await worker.keystore.isUnlocked()).toBe(false);
  });

  it.each([8 * HOUR, DAY])("leaves a wallet set to %i minutes unlocked", async (minutes) => {
    const worker = await boot(minutes);
    await worker.idleState("locked");
    expect(await worker.keystore.isUnlocked()).toBe(true);
  });

  it("locks the wallet when the setting can't be read", async () => {
    const worker = await boot(DAY);
    const { walletStore } = await import("../../state/wallet-store");
    vi.spyOn(walletStore, "getState").mockRejectedValue(new Error("storage"));
    await worker.idleState("locked");
    expect(await worker.keystore.isUnlocked()).toBe(false);
  });
});

describe("coming back", () => {
  it("restarts the countdown inside the setting", async () => {
    const worker = await boot(DAY);
    const due = worker.alarmDue(ALARM)!;
    sleepFor(8 * HOUR);
    await worker.idleState("active");
    expect(await worker.keystore.isUnlocked()).toBe(true);
    expect(worker.alarmDue(ALARM)).toBeGreaterThan(due);
  });

  it.each(["active", "a wallet page"])("locks past the setting, before the overdue alarm fires (%s)", async (how) => {
    const worker = await boot(DAY);
    sleepFor(DAY + 1);
    if (how === "active") await worker.idleState("active");
    else await worker.fromApprove({ type: "USER_ACTIVE" });
    await vi.waitFor(async () => expect(await worker.keystore.isUnlocked()).toBe(false));
  });

  it("starts afresh on an unlock, whatever an old alarm says", async () => {
    const worker = await boot(DAY);
    await worker.vault("lock");
    sleepFor(2 * DAY);
    await worker.vault("unlock", PASSWORD);
    await vi.waitFor(() => expect(worker.alarmDue(ALARM)).toBeGreaterThan(Date.now()));
    expect(await worker.keystore.isUnlocked()).toBe(true);
  });
});
