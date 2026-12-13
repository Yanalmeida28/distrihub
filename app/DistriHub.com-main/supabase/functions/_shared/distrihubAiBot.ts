// Pure routing policy for a future authenticated customer-service endpoint.
// Never treat model-generated intent as authorization to send or mutate data.
export type BotIntent = 'stock' | 'quote' | 'human' | 'unknown';
export type BotDecision = { action: 'lookup_stock' | 'prepare_quote' | 'handoff'; reason: string; automaticSend: false };
export function decideBotAction(input: { intent: BotIntent; channelVerified: boolean; companyEnabled: boolean; customerConsented: boolean }): BotDecision {
  const handoff = (reason: string): BotDecision => ({ action: 'handoff', reason, automaticSend: false });
  if (input.channelVerified !== true || input.companyEnabled !== true || input.customerConsented !== true) return handoff('authorization_required');
  switch (input.intent) {
    case 'stock': return { action: 'lookup_stock', reason: 'public_product_availability', automaticSend: false };
    case 'quote': return { action: 'prepare_quote', reason: 'retail_draft_requires_review', automaticSend: false };
    default: return handoff('human_review_required');
  }
}
// Customer-facing stock output deliberately excludes quantities, wholesale,
// internal IDs, supplier information and cost. Uncontrolled stock is unknown.
export function publicAvailability(product: { name: string; stockControlled: boolean; stock: number | null; retailPrice: number }) {
  if (typeof product.name !== 'string' || !Number.isFinite(product.retailPrice) || product.retailPrice <= 0) throw new Error('BOT_PRODUCT_REVIEW_REQUIRED');
  return {
    name: product.name,
    availability: product.stockControlled === true && Number.isSafeInteger(product.stock) && product.stock !== null
      ? (product.stock > 0 ? 'available' : 'unavailable') : 'confirm_with_seller',
    retailPrice: product.retailPrice,
  };
}
// No webhooks, channel credentials, message delivery, or customer persistence.
// Future endpoint must verify channel signatures, deduplicate events, enforce
// tenant/branch authorization and quota, and obtain human approval before send.
