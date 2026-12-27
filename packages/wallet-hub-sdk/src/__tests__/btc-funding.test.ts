import { expect, it } from "vitest";
import { planBtcFunding } from "../btc-funding";

const policy = { feeRate: 1, recipientScriptBytes: 34, changeDust: 330 };
const funds = (...values: number[]) => ({
  spendable: values.map(value => ({ value })),
  spendableSats: values.reduce((a,b) => a+b, 0),
  protectedSats: 0,
});

it("accounts for the extra inputs before committing to a fee", () => {
  expect(() => planBtcFunding(funds(600, 560), 1000, policy)).toThrow(/Insufficient/);
  const plan = planBtcFunding(funds(600, 560, 550), 1000, policy);
  expect(plan.selected).toHaveLength(3);
  expect(plan.feeSats).toBe(269);
  expect(plan.changeSats).toBe(441);
});
it("includes omitted change in the fee and keeps exact dust", () => {
  expect(planBtcFunding(funds(1483), 1000, policy)).toMatchObject({ feeSats: 483, changeSats: 0 });
  expect(planBtcFunding(funds(1484), 1000, policy)).toMatchObject({ feeSats: 154, changeSats: 330 });
});
it("sweeps economical inputs into one recipient output", () => {
  expect(planBtcFunding(funds(1000, 900, 10), "max", policy)).toMatchObject({
    amountSats: 1731, totalInput: 1900, feeSats: 169, changeSats: 0,
  });
});

it.each([NaN, Infinity, -1, 0, 1.5])("rejects invalid satoshi amount %s", (amount) => {
  expect(() => planBtcFunding(funds(1000), amount, policy)).toThrow(/Invalid Bitcoin amount/);
});
