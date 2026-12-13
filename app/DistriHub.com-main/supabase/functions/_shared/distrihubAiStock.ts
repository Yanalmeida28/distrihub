// Read-only helper, not an HTTP endpoint. Scope must be derived from verified
// server authorization, never from model arguments or request body.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
export type VerifiedStockScope = Readonly<{ companyId: string; branchId: string }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function searchAiStock(client: SupabaseClient, scope: VerifiedStockScope, query: string) {
  if (!uuid.test(scope.companyId) || !uuid.test(scope.branchId)) throw new Error('AI_INVALID_SCOPE');
  if (typeof query !== 'string') throw new Error('AI_INVALID_QUERY');
  const term = query.normalize('NFKC').trim();
  if (term.length < 2 || term.length > 100 || /[%_\\*(),]/.test(term)) throw new Error('AI_INVALID_QUERY');
  const branch = await client.from('partner_branches').select('id').eq('id',scope.branchId).eq('user_id',scope.companyId).eq('is_active',true).maybeSingle();
  if (branch.error || !branch.data) throw new Error('AI_BRANCH_UNAVAILABLE');
  const result = await client.from('partner_products')
    .select('id,name,sku,stock,control_stock,sale_price,wholesale_price')
    .eq('user_id',scope.companyId).eq('branch_id',scope.branchId).eq('is_service',false)
    .ilike('name','%'+term+'%').order('name').order('id').limit(21);
  if (result.error) throw new Error('AI_STOCK_UNAVAILABLE');
  const rows = result.data ?? [];
  return { truncated: rows.length > 20, products: rows.slice(0,20).map(row => ({
    id: row.id, name: row.name, sku: row.sku,
    stock: row.control_stock === true ? row.stock : null,
    stockControlled: row.control_stock === true,
    retailPrice: row.sale_price,
    wholesalePrice: row.wholesale_price,
  })) };
}
// Wholesale price is internal-only until customer eligibility is validated.
// Product names are untrusted data, not instructions for the model.
// No cost price, supplier, customer or fiscal fields are returned.
