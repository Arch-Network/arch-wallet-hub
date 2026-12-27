/** The caller partitions out inscriptions and rune-bearing outputs first.
 * Inputs are Taproot key-path spends. The recipient can use any standard
 * address type, so price its actual script and omit change below dust. */
export function planBtcFunding<T extends { value: number }>(
  funds: { spendable: T[]; spendableSats: number; protectedSats: number },
  amount: number | "max",
  policy: { feeRate: number; recipientScriptBytes: number; changeDust: number } | { fixedFee: number },
) {
  const { spendable, spendableSats, protectedSats } = funds;
  if (amount !== "max" && (!Number.isSafeInteger(amount) || amount <= 0)) {
    throw new Error("Invalid Bitcoin amount");
  }
  if (spendable.some(({ value }) => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error("Invalid Bitcoin input value");
  }
  if ("fixedFee" in policy && (!Number.isSafeInteger(policy.fixedFee) || policy.fixedFee < 0)) {
    throw new Error("Invalid Bitcoin fee");
  }
  const sorted = [...spendable].sort((a, b) => b.value - a.value);
  const selected: T[] = [];
  let totalInput = 0;
  const rate = "feeRate" in policy ? policy.feeRate : 0;
  if ("feeRate" in policy && (!Number.isFinite(rate) || rate <= 0)) throw new Error("Invalid Bitcoin fee rate");
  const size = (inputs: number, change: boolean) => {
    const recipient = "recipientScriptBytes" in policy ? policy.recipientScriptBytes : 34;
    return Math.ceil(10.5 + (inputs >= 253 ? 2 : 0) + inputs * 57.5 + 9 + recipient + (change ? 43 : 0));
  };
  const fee = (inputs: number, change: boolean) =>
    "fixedFee" in policy ? policy.fixedFee : Math.ceil(size(inputs, change) * rate);

  // For MAX take the most valuable prefix after fees. Spending tiny outputs
  // can actually reduce the amount delivered to the recipient.
  let bestAmount = 0;
  let bestCount = 0;
  for (const input of sorted) {
    totalInput += input.value;
    selected.push(input);
    const available = totalInput - fee(selected.length, false);
    if (amount !== "max" && available >= amount) break;
    if (available > bestAmount) {
      bestAmount = available;
      bestCount = selected.length;
    }
  }
  if (amount === "max" && bestCount > 0) {
    selected.length = bestCount;
    totalInput = selected.reduce((sum, u) => sum + u.value, 0);
  }
  const amountSats = amount === "max" ? bestAmount : amount;
  const needed = Math.max(amountSats, 1) + fee(Math.max(1, selected.length), false);
  if (totalInput < needed || !amountSats) {
    if (protectedSats > 0 && spendableSats + protectedSats >= needed) {
      throw Object.assign(new Error(
        `Insufficient spendable BTC. ${spendableSats} sats available, ${protectedSats} sats locked in inscriptions or runes.`,
      ), { code: "INSUFFICIENT_SPENDABLE_BTC", spendableSats, protectedSats });
    }
    throw Object.assign(new Error(`Insufficient BTC. Need ${needed} sats including the network fee.`),
      { code: "INSUFFICIENT_BALANCE" });
  }
  const remainder = totalInput - amountSats;
  const change = remainder - fee(selected.length, true);
  const changeSats = change >= ("changeDust" in policy ? policy.changeDust : 1) ? change : 0;
  const feeSats = remainder - changeSats;
  const vsize = size(selected.length, changeSats > 0);
  return { selected, totalInput, amountSats, changeSats, feeSats, vsize };
}
