/** Standard Sunday outing forecast, in USD cents. The editable assumptions are independent of native quotes and the ledger. */
export type OutingScenario = {
  firstChildren: number;
  secondChildren: number;
  nonpayingChildren: number;
  transactions: number;
  fixedCostMinor: number;
  costPerChildMinor: number;
  feeBasisPoints: number;
  feePerTransactionMinor: number;
};

export function calculateOutingScenario(input: OutingScenario) {
  if (!Object.values(input).every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
  const count = input.firstChildren + input.secondChildren + input.nonpayingChildren;
  if (
    count > 10 ||
    input.secondChildren > input.firstChildren ||
    input.feeBasisPoints > 10000 ||
    input.fixedCostMinor > 100_000_000 ||
    input.costPerChildMinor > 100_000_000 ||
    input.feePerTransactionMinor > 100_000_000 ||
    input.transactions > 1000
  )
    return null;
  const grossMinor = input.firstChildren * 15000 + input.secondChildren * 10000;
  const feeMinor =
    Math.round((grossMinor * input.feeBasisPoints) / 10000) + input.feePerTransactionMinor * input.transactions;
  const expensesMinor = input.fixedCostMinor + input.costPerChildMinor * count + feeMinor;
  return { grossMinor, feeMinor, expensesMinor, contributionMinor: grossMinor - expensesMinor };
}
