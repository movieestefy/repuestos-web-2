const roundUsd = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;

export function applyPartialLedgerPayment(
  totalUsd: number,
  paidUsd: number,
  paymentUsd: number,
): { paidUsd: number; balanceUsd: number; status: "open" | "paid" } | null {
  if (
    !Number.isFinite(totalUsd) ||
    !Number.isFinite(paidUsd) ||
    !Number.isFinite(paymentUsd) ||
    totalUsd <= 0 ||
    paidUsd < 0 ||
    paidUsd > totalUsd ||
    paymentUsd <= 0
  ) {
    return null;
  }

  const balanceUsd = roundUsd(totalUsd - paidUsd);
  if (paymentUsd > balanceUsd) return null;
  const nextPaidUsd = roundUsd(paidUsd + paymentUsd);
  if (nextPaidUsd > totalUsd) return null;
  const remainingUsd = roundUsd(totalUsd - nextPaidUsd);
  return {
    paidUsd: nextPaidUsd,
    balanceUsd: remainingUsd,
    status: remainingUsd === 0 ? "paid" : "open",
  };
}
