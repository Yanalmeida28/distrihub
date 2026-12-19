import type { PartnerProduct, PartnerSale } from '../types';

export function analyzeReplenishment(products: readonly PartnerProduct[], sales: readonly PartnerSale[]) {
  const completedSales = sales.filter((s) => s.status === 'concluida');
  const productStats: Record<string, { name: string; sku: string | null; stock: number; minStock: number; totalSold: number; revenue: number; tracksStock: boolean }> = {};

  for (const product of products) {
    productStats[product.id] = {
      name: product.name,
      sku: product.sku,
      stock: product.stock,
      minStock: product.min_stock,
      totalSold: 0,
      revenue: 0,
      tracksStock: !product.is_service && product.control_stock !== false,
    };
  }

  for (const sale of completedSales) {
    for (const item of sale.items) {
      if (productStats[item.product_id]) {
        productStats[item.product_id].totalSold += item.quantity;
        productStats[item.product_id].revenue += item.unit_price * item.quantity;
      }
    }
  }

  const ranked = Object.entries(productStats)
    .filter(([, s]) => s.tracksStock)
    .map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => b.revenue - a.revenue);

  const totalRevenue = ranked.reduce((sum, r) => sum + r.revenue, 0);
  let cumulative = 0;
  const withClass = ranked.map((r) => {
    const previousPct = totalRevenue > 0 ? (cumulative / totalRevenue) * 100 : 0;
    let abcClass: 'A' | 'B' | 'C' | 'N' = 'N';
    if (r.revenue > 0) abcClass = previousPct < 70 ? 'A' : previousPct < 90 ? 'B' : 'C';
    cumulative += r.revenue;
    const pct = totalRevenue > 0 ? (cumulative / totalRevenue) * 100 : 0;
    return { ...r, abcClass, cumulativePct: pct };
  });

  return withClass;
}
