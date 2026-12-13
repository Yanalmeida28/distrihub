import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';

export type VerifiedStockScope = Readonly<{ companyId: string; branchId: string }>;
export const aiUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopedProducts(client: SupabaseClient, scope: VerifiedStockScope) {
  if (!aiUuid.test(scope.companyId) || !aiUuid.test(scope.branchId)) throw new Error('AI_INVALID_SCOPE');
  return client.from('partner_products')
    .select('id,name,sku,stock,control_stock,sale_price,wholesale_price')
    .eq('user_id',scope.companyId).eq('branch_id',scope.branchId).eq('is_service',false);
}

function project(row: {id:string; name:string; sku:string|null; stock:number; control_stock:boolean; sale_price:number; wholesale_price:number|null}) {
  return { id:row.id, name:row.name, sku:row.sku, stock:row.control_stock === true ? row.stock : null,
    stockControlled:row.control_stock === true, retailPrice:row.sale_price, wholesalePrice:row.wholesale_price };
}

export function aiSearchTerm(query: unknown): string {
  if (typeof query !== 'string') throw new Error('AI_INVALID_QUERY');
  const term = query.normalize('NFKC').trim();
  if (term.length < 2 || term.length > 100 || /[%_\\*(),]/.test(term)) throw new Error('AI_INVALID_QUERY');
  return term;
}

export async function searchAiStock(client: SupabaseClient, scope: VerifiedStockScope, query: string) {
  const term = aiSearchTerm(query);
  // Scope is independently checked in the authorization RPC, and every read is scoped again.
  const result = await scopedProducts(client,scope).ilike('name','%'+term+'%').order('name').order('id').limit(21);
  if (result.error) throw new Error('AI_STOCK_UNAVAILABLE');
  const rows = result.data ?? [];
  return { truncated:rows.length>20, products:rows.slice(0,20).map(project) };
}

export async function readAiQuoteProducts(client: SupabaseClient, scope: VerifiedStockScope, ids: string[]) {
  if (!ids.length || ids.length>50 || !ids.every(id=>aiUuid.test(id))) throw new Error('AI_INVALID_INPUT');
  const result = await scopedProducts(client,scope).in('id',ids);
  if (result.error) throw new Error('AI_STOCK_UNAVAILABLE');
  return (result.data ?? []).map(project);
}
