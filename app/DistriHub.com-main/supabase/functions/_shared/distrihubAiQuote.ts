// Pure draft calculator. No database writes, reservations or sales.
// Input products must come from an authorized, fresh, branch-scoped lookup.
export type QuoteProduct = { id: string; name: string; stock: number | null; stockControlled: boolean; retailPrice: number; wholesalePrice: number | null };
export type QuoteRequest = { productId: string; quantity: number };
function cents(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10000000) throw new Error('QUOTE_INVALID_PRICE');
  const rounded = Math.round(value * 100);
  if (Math.abs(value * 100 - rounded) > 0.00001) throw new Error('QUOTE_INVALID_PRICE_PRECISION');
  return rounded;
}
export function prepareAiQuote(products: readonly QuoteProduct[], requests: readonly QuoteRequest[]) {
  if (!Array.isArray(requests) || requests.length < 1 || requests.length > 50) throw new Error('QUOTE_INVALID_ITEMS');
  const quantities = new Map<string, number>();
  for (const request of requests) {
    if (!request || typeof request.productId !== 'string' || !Number.isSafeInteger(request.quantity) || request.quantity < 1 || request.quantity > 10000) throw new Error('QUOTE_INVALID_QUANTITY');
    const quantity = (quantities.get(request.productId) ?? 0) + request.quantity;
    if (quantity > 10000) throw new Error('QUOTE_INVALID_QUANTITY');
    quantities.set(request.productId, quantity);
  }
  const items = Array.from(quantities, ([id, quantity]) => {
    const matches = products.filter(product => product.id === id);
    if (matches.length !== 1) throw new Error('QUOTE_PRODUCT_UNAVAILABLE');
    const product = matches[0];
    if (product.stockControlled && (!Number.isSafeInteger(product.stock) || product.stock === null || product.stock < quantity)) throw new Error('QUOTE_INSUFFICIENT_STOCK');
    // Retail only until wholesale eligibility is enforced by existing ERP rules.
    const unitPriceCents = cents(product.retailPrice);
    if (unitPriceCents === 0) throw new Error('QUOTE_PRICE_REQUIRES_REVIEW');
    return { productId: id, name: product.name, quantity, unitPriceCents, totalCents: unitPriceCents * quantity, availabilityVerified: product.stockControlled };
  });
  const totalCents = items.reduce((sum, item) => sum + item.totalCents, 0);
  if (!Number.isSafeInteger(totalCents)) throw new Error('QUOTE_TOTAL_OVERFLOW');
  return { status: 'draft' as const, currency: 'BRL' as const, priceMode: 'retail' as const, items, totalCents, requiresApproval: true, stockReserved: false };
}
