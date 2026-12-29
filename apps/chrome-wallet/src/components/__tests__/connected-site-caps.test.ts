// @vitest-environment happy-dom
/** Settings → Connected Sites: a daily spend cap changes only with the password. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WrongPasswordError } from "../../crypto/keystore-public";
import { DEFAULT_SITE_PERMISSIONS } from "../../state/types";

const setSiteSpendingCaps = vi.hoisted(() => vi.fn());
vi.mock("../../state/wallet-store", () => ({ walletStore: { setSiteSpendingCaps } }));
const { ConnectedSiteRow } = await import("../ConnectedSiteRow");

const ORIGIN = "https://dapp.example";
let root: Root;
let el: HTMLDivElement;
const settle = () => new Promise((r) => setTimeout(r, 20));
const form = (title: string) => el.querySelector<HTMLFormElement>(`form[aria-label="${title}"]`)!;
const input = (title: string, type: "text" | "password") => form(title).querySelector<HTMLInputElement>(`[type=${type}]`);
const button = (title: string, name: string) =>
  [...form(title).querySelectorAll("button")].find((b) => b.textContent === name)!;
const type = async (field: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
};
const click = async (b: HTMLButtonElement) => {
  b.click();
  await settle();
};

const ARCH = "Daily ARCH spend cap";
const BTC = "Daily Bitcoin spend cap";

beforeEach(async () => {
  setSiteSpendingCaps.mockReset().mockResolvedValue(undefined);
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  const permissions = { ...DEFAULT_SITE_PERMISSIONS, spendingLimitSatsPerDay: 1_500_000_000 };
  const site = { origin: ORIGIN, connectedAt: 0, accountId: "a", permissions };
  root.render(createElement(ConnectedSiteRow, { origin: ORIGIN, site, onDisconnect: () => {} }));
  await settle();
  await click([...el.querySelectorAll("button")].find((b) => b.textContent === "Manage")!);
});
afterEach(() => {
  root.unmount();
  el.remove();
});

it("raises a cap with the password, and only then", async () => {
  expect(input(ARCH, "text")!.value).toBe("1.5");
  expect(button(ARCH, "Save").disabled).toBe(true);
  await type(input(ARCH, "text")!, "20");
  await click(button(ARCH, "Save"));
  expect(setSiteSpendingCaps).not.toHaveBeenCalled();
  expect(button(ARCH, "Save cap").disabled).toBe(true);

  setSiteSpendingCaps.mockRejectedValueOnce(new WrongPasswordError());
  await type(input(ARCH, "password")!, "wrong");
  await click(button(ARCH, "Save cap"));
  expect(form(ARCH).querySelector('[role="alert"]')!.textContent).toBe("Incorrect password");
  expect(input(ARCH, "password")!.value).toBe("");

  await type(input(ARCH, "password")!, "right");
  await click(button(ARCH, "Save cap"));
  expect(setSiteSpendingCaps).toHaveBeenLastCalledWith(ORIGIN, { spendingLimitSatsPerDay: 20_000_000_000 }, "right");
  expect(input(ARCH, "password")).toBeNull();
  expect(button(ARCH, "Saved")).toBeTruthy();
});

it("removes a cap when the field is cleared", async () => {
  await type(input(ARCH, "text")!, "");
  await click(button(ARCH, "Save"));
  await type(input(ARCH, "password")!, "right");
  await click(button(ARCH, "Remove cap"));
  expect(setSiteSpendingCaps).toHaveBeenCalledWith(ORIGIN, { spendingLimitSatsPerDay: undefined }, "right");
});

it("takes a Bitcoin cap in BTC and stores it in sats", async () => {
  await type(input(BTC, "text")!, "0.015");
  await click(button(BTC, "Save"));
  await type(input(BTC, "password")!, "right");
  await click(button(BTC, "Save cap"));
  expect(setSiteSpendingCaps).toHaveBeenCalledWith(ORIGIN, { btcSpendingLimitSatsPerDay: 1_500_000 }, "right");
});

it("editing the amount after the password prompt opened asks again", async () => {
  await type(input(BTC, "text")!, "10");
  await click(button(BTC, "Save"));
  await type(input(BTC, "password")!, "right");
  await type(input(BTC, "text")!, "1000000");
  expect(input(BTC, "password")).toBeNull();
  expect(setSiteSpendingCaps).not.toHaveBeenCalled();
});

it.each([
  [ARCH, "1.0000000001"],
  [ARCH, "-1"],
  [ARCH, "9999999999"],
  [ARCH, "1e3"],
  [BTC, "0.000000001"],
  [BTC, "99999999999999999999"],
])("%s refuses %s", async (title, text) => {
  await type(input(title, "text")!, text);
  await click(button(title, "Save"));
  expect(form(title).querySelector('[role="alert"]')!.textContent).toMatch(/leave blank for no cap/);
  expect(input(title, "password")).toBeNull();
});
