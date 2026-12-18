// Cadastro stores an omitted cost as zero. Suppress profitability when the
// stored cost cannot be distinguished from an unregistered cost.
export function positiveProductAmountCents(value: string): number | null {
  if (!value.trim()) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function productProfitMetrics(cost: string, price: string) {
  const costCents = positiveProductAmountCents(cost);
  const priceCents = positiveProductAmountCents(price);
  if (costCents === null || priceCents === null) return null;
  const profitCents = priceCents - costCents;
  return {
    grossProfit: profitCents / 100,
    markup: (profitCents / costCents) * 100,
    grossMargin: (profitCents / priceCents) * 100,
  };
}
