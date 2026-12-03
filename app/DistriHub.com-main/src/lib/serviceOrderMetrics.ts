import type { ServiceOrder, ServiceOrderItem } from '../types';

type RankingRow = { name: string; count: number };
type CompletedOrder = { day: number; revenue: number | null; cost: number | null; model: string; items: ServiceOrderItem[] };

function moneyCents(value: number): number | null {
  const amount = Math.round(value * 100);
  return typeof value === 'number' && value >= 0 && Number.isSafeInteger(amount) ? amount : null;
}

export function completedServiceOrders(orders: ServiceOrder[], items: ServiceOrderItem[], company: string, branch: string) {
  const byOrder = new Map<string, ServiceOrderItem[]>();
  for (const item of items) {
    if (item.user_id !== company || (branch && item.branch_id !== branch)) continue;
    const list = byOrder.get(item.service_order_id) ?? [];
    list.push(item);
    byOrder.set(item.service_order_id, list);
  }

  const seen = new Set<string>();
  const completed: CompletedOrder[] = [];
  let undated = 0;
  for (const order of orders) {
    if (order.user_id !== company || (branch && order.branch_id !== branch) || seen.has(order.id)) continue;
    if (order.status !== 'finalizada' && order.status !== 'entregue') continue;
    seen.add(order.id);
    const dates = (Array.isArray(order.status_history) ? order.status_history : [])
      .filter(entry => entry.status === 'finalizada' || entry.status === 'entregue')
      .map(entry => Date.parse(entry.at)).filter(Number.isFinite);
    if (!dates.length) { undated++; continue; }
    const parts = (byOrder.get(order.id) ?? []).filter(item => item.branch_id === order.branch_id);
    let cost = 0;
    let partsRevenue = 0;
    let missingCost = false;
    for (const part of parts) {
      const unit = moneyCents(part.unit_cost);
      const price = moneyCents(part.unit_price);
      if ((!part.product_id && part.manual_cost_recorded !== true) || unit === null || price === null || !Number.isSafeInteger(part.quantity) || part.quantity <= 0) {
        missingCost = true;
      } else {
        cost += unit * part.quantity;
        partsRevenue += price * part.quantity;
      }
    }
    missingCost ||= partsRevenue !== moneyCents(order.parts_total);
    const model = [order.equipment_brand, order.equipment_model].map(value => value?.trim()).filter(Boolean).join(' ');
    completed.push({
      day: Math.min(...dates), revenue: moneyCents(order.total),
      cost: missingCost || !Number.isSafeInteger(cost) ? null : cost,
      model: order.equipment_model?.trim() ? model : order.equipment_identification?.trim() ?? '', items: parts,
    });
  }
  return { completed, undated };
}

export function serviceOrderPeriod(completed: CompletedOrder[], start: Date, end: Date, rank = false) {
  const models = new Map<string, RankingRow>();
  const parts = new Map<string, RankingRow>();
  const add = (rows: Map<string, RankingRow>, value: string, quantity: number) => {
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const key = name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
    const row = rows.get(key) ?? { name, count: 0 };
    row.count += quantity;
    rows.set(key, row);
  };
  let orders = 0, revenueCents = 0, costCents = 0, missingRevenue = 0, missingCost = 0;
  for (const order of completed) {
    if (order.day < start.getTime() || order.day >= end.getTime()) continue;
    orders++;
    if (order.revenue === null) missingRevenue++;
    else revenueCents += order.revenue;
    if (order.cost === null) missingCost++;
    else costCents += order.cost;
    if (rank) {
      add(models, order.model, 1);
      for (const part of order.items) {
        if (Number.isSafeInteger(part.quantity) && part.quantity > 0) add(parts, part.product_name, part.quantity);
      }
    }
  }
  const topTen = (rows: Map<string, RankingRow>) => [...rows.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR')).slice(0, 10);
  return {
    orders, missingRevenue, missingCost, revenue: revenueCents / 100,
    cost: missingCost || !Number.isSafeInteger(costCents) ? null : costCents / 100,
    models: topTen(models), parts: topTen(parts),
  };
}
