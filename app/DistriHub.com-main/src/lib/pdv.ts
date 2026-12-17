import type { PartnerSale, SalePayment, PartnerCustomer, PartnerProduct } from '../types';

export type BasePriceTable = 'varejo' | 'atacado' | 'premium';
export type PriceTable = BasePriceTable | `lista:${string}`;
export type CustomPriceList = {
  id: string;
  name: string;
  base_table: BasePriceTable;
  adjustment_bps: number;
  prices: Readonly<Record<string, number>>;
};

export function customerPriceTable(customer: Pick<PartnerCustomer, 'price_table' | 'customer_type'> | undefined, fallback: 'varejo' | 'atacado'): PriceTable {
  const table = customer?.price_table;
  if (table === 'premium' || table === 'atacado' || table === 'varejo') return table;
  return table?.startsWith('lista:') ? table as PriceTable : fallback;
}

export function priceTableName(table: PriceTable, lists: readonly CustomPriceList[] = []): string {
  if (table === 'varejo') return 'Varejo';
  if (table === 'atacado') return 'Atacado';
  if (table === 'premium') return 'Premium';
  return lists.find(list => `lista:${list.id}` === table)?.name ?? 'Tabela indisponível';
}

export function productTablePrice(product: Pick<PartnerProduct, 'sale_price' | 'wholesale_price' | 'premium_price'> & { id?: string }, table: PriceTable, lists: readonly CustomPriceList[] = []): number {
  if (table !== 'varejo' && table !== 'atacado' && table !== 'premium') {
    const list = lists.find(candidate => `lista:${candidate.id}` === table);
    if (!list) throw new Error('Tabela de preços indisponível. Atualize os dados antes de vender.');
    const fixedPrice = product.id ? list.prices[product.id] : undefined;
    if (fixedPrice !== undefined) return fixedPrice;
    const cents = Math.round(productTablePrice(product, list.base_table) * 100);
    const price = Math.round(cents * (10000 + list.adjustment_bps) / 10000) / 100;
    if (!validSalePrice(price)) throw new Error('Preço fora do limite desta tabela.');
    return price;
  }
  if (table === 'premium') {
    if (product.premium_price == null || !validSalePrice(product.premium_price)) throw new Error('Defina um preço Premium válido para este produto no Cadastro.');
    return product.premium_price;
  }
  return table === 'atacado' && product.wholesale_price > 0 ? product.wholesale_price : product.sale_price;
}

export function validSalePrice(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 99999999.99 && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
}

export function saleChargeTotal(sale: { total: number; freight_fee?: number }): number {
  return (Math.round(sale.total * 100) + Math.round((sale.freight_fee ?? 0) * 100)) / 100;
}

const immediateSalePaymentMethods: ReadonlyArray<string> = ['cartao', 'cartao_credito', 'cartao_debito', 'dinheiro', 'pix'];
export type SplitPaymentDraft = Record<Exclude<SalePayment['method'], 'credito_rma'>, string>;
export const emptySplitPaymentDraft: SplitPaymentDraft = { dinheiro: '', pix: '', cartao: '', cartao_credito: '', cartao_debito: '' };
export const salePaymentLabels: Record<string, string> = { dinheiro: 'Dinheiro', pix: 'PIX', cartao: 'Cartão', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito', faturado: 'Faturado B2B', misto: 'Pagamento dividido', credito_rma: 'Crédito de devolução' };

export function splitPaymentDraft(payments: SalePayment[] = []): SplitPaymentDraft {
  const draft = { ...emptySplitPaymentDraft };
  for (const payment of payments) if (payment.method !== 'credito_rma' && payment.method in draft) draft[payment.method] = String(payment.amount);
  return draft;
}

export function draftPayments(draft: SplitPaymentDraft): SalePayment[] {
  return (['cartao', 'cartao_credito', 'cartao_debito', 'dinheiro', 'pix'] as const).map(method => ({ method, amount: Number(draft[method] || 0) })).filter(payment => payment.amount !== 0);
}

export function splitPaymentError(total: number, payments: SalePayment[]): string | null {
  if (payments.some(payment => (payment.method !== 'credito_rma' && !immediateSalePaymentMethods.includes(payment.method)) || !validSalePrice(payment.amount) || payment.amount <= 0)) return 'Informe valores de pagamento válidos com até duas casas decimais.';
  const hasReturnCredit = payments.some(payment => payment.method === 'credito_rma');
  if (payments.length < (hasReturnCredit ? 1 : 2) || payments.length > (hasReturnCredit ? 6 : 5) || new Set(payments.map(payment => payment.method)).size !== payments.length) return 'Informe pelo menos duas formas de pagamento diferentes.';
  if (payments.reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0) !== Math.round(total * 100)) return 'A soma dos pagamentos deve ser igual ao total da venda, incluindo o frete.';
  return null;
}

export function salePaymentParts(sale: Pick<PartnerSale, 'total' | 'freight_fee' | 'payment_method' | 'payment_splits'>): { method: string; amount: number }[] {
  return sale.payment_method === 'misto' && Array.isArray(sale.payment_splits) && sale.payment_splits.length
    ? sale.payment_splits : [{ method: sale.payment_method || 'outros', amount: saleChargeTotal(sale) }];
}

export function salePaymentDescription(sale: Pick<PartnerSale, 'total' | 'freight_fee' | 'payment_method' | 'payment_splits'>): string {
  if (sale.payment_method !== 'misto') return salePaymentLabels[sale.payment_method ?? ''] ?? sale.payment_method ?? 'Não informado';
  const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  return salePaymentParts(sale).map(payment => `${salePaymentLabels[payment.method] ?? payment.method}: ${currency.format(payment.amount)}`).join(' + ');
}

// Allocate merchandise revenue in cents; freight stays out of revenue by payment method.
export function saleRevenuePayments(sale: Pick<PartnerSale, 'total' | 'freight_fee' | 'payment_method' | 'payment_splits'>): { method: string; amount: number }[] {
  const payments = salePaymentParts(sale);
  const totalCents = Math.round(sale.total * 100);
  const chargeCents = Math.round(saleChargeTotal(sale) * 100);
  let allocated = 0;
  return payments.map((payment, index) => {
    const cents = index === payments.length - 1 ? totalCents - allocated : chargeCents > 0 ? Math.round(totalCents * Math.round(payment.amount * 100) / chargeCents) : 0;
    allocated += cents;
    return { method: payment.method, amount: cents / 100 };
  });
}

// Catalog prices are stored in cents. Avoid binary floating point drift in the declared total.
// This is display/request arithmetic only; the RPC validates every price and the total.
export function pdvTotal(items: Pick<PartnerSale['items'][number], 'unit_price' | 'quantity'>[]): number {
  return items.reduce((cents, item) => cents + Math.round(item.unit_price * 100) * item.quantity, 0) / 100;
}

export interface CustomerCredit {
  customer_id: string;
  allow_credit: boolean;
  credit_limit: number;
  used: number;
  available: number;
}

export function billedSaleError(credit: CustomerCredit | undefined, customerId: string | null, total: number): string | null {
  if (!customerId) return 'Selecione um cliente para usar Faturado B2B.';
  if (!credit) return 'Não foi possível consultar o crédito. Atualize os dados antes de finalizar.';
  if (!credit.allow_credit) return 'Este cliente não possui crédito permitido.';
  if (total > Number(credit.available)) return 'Crédito disponível insuficiente para esta venda.';
  return null;
}

export function pdvErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return 'Não foi possível concluir a operação.';
}

export function isDefinitiveSaleRejection(code: string): boolean {
  // Connection errors (08xxx) and unknown completion (40003) are deliberately excluded.
  return /^(22|23)/.test(code) || ['P0001', '42501', '40001', '40P01', '57014', '42883', 'PGRST202'].includes(code);
}

// Only the immutable business request is compared. No operator credentials enter this object.
export function saleRequestKey(sale: Partial<PartnerSale>): string {
  return JSON.stringify([
    sale.customer_id ?? null, sale.customer_name, sale.items, sale.total, sale.freight_fee ?? 0,
    [...(sale.payment_splits ?? [])].map(({ method, amount }) => ({ method, amount })).sort((a, b) => a.method < b.method ? -1 : a.method > b.method ? 1 : 0),
    sale.imei ?? null, sale.serial_number ?? null, sale.payment_method ?? null,
    sale.branch_id, sale.salesperson_id ?? null, sale.customer_type ?? 'varejo',
    sale.delivery_type ?? 'balcao', sale.origin ?? 'pdv', sale.status ?? 'concluida',
    sale.cash_session_id ?? null, sale.rma_credit_id ?? null, sale.observations ?? null,
  ]);
}

// Per authenticated user/company. Persist the request, never a PIN or session token.
export class PdvSaleAttemptStore {
  constructor(private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, private scope: string,
    private legacyStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {}
  private get key() { return `distrihub:pdv-attempt:${this.scope}`; }
  read(): PartnerSale | null {
    const current = this.storage.getItem(this.key);
    const legacy = this.legacyStorage !== this.storage ? this.legacyStorage?.getItem(this.key) : null;
    if (current && legacy && (JSON.parse(current).id !== JSON.parse(legacy).id
      || saleRequestKey(JSON.parse(current)) !== saleRequestKey(JSON.parse(legacy)))) {
      throw new Error('Há duas tentativas de venda pendentes neste navegador. Solicite conciliação antes de iniciar outra venda.');
    }
    const value = current || legacy;
    if (!value) return null;
    const sale = JSON.parse(value) as PartnerSale;
    if (!sale.id || !sale.branch_id || !Array.isArray(sale.items)) {
      throw new Error('Tentativa de venda inválida no navegador. Solicite conciliação antes de iniciar outra venda.');
    }
    if (!current && legacy) {
      // begin's explicit allowlist also protects migration of old tab storage.
      this.storage.setItem(this.key, JSON.stringify(this.allowed(sale)));
    }
    if (legacy) this.legacyStorage?.removeItem(this.key);
    return sale;
  }
  begin(sale: PartnerSale): PartnerSale {
    const pending = this.read();
    if (pending) {
      if (saleRequestKey(pending) !== saleRequestKey(sale)) {
        throw new Error('Existe uma venda com resultado pendente. Use Recuperar venda pendente antes de iniciar outra.');
      }
      return pending;
    }
    // Persist an explicit allowlist, even if a caller supplies extra runtime properties.
    const stored = this.allowed(sale);
    this.storage.setItem(this.key, JSON.stringify(stored));
    return stored;
  }
  private allowed(sale: PartnerSale): PartnerSale {
    return {
      id: sale.id, user_id: sale.user_id, customer_id: sale.customer_id, customer_name: sale.customer_name,
      items: sale.items.map(({ product_id, name, quantity, unit_price }) => ({ product_id, name, quantity, unit_price })),
      total: sale.total, freight_fee: sale.freight_fee ?? 0, imei: sale.imei, serial_number: sale.serial_number, payment_method: sale.payment_method,
      payment_splits: sale.payment_splits?.map(({ method, amount }) => ({ method, amount })) ?? [],
      salesperson_id: sale.salesperson_id, branch_id: sale.branch_id, customer_type: sale.customer_type,
      delivery_type: sale.delivery_type, status: sale.status, origin: sale.origin, online_payment: sale.online_payment,
      payment_status: sale.payment_status, created_at: sale.created_at,
      draft_scope: sale.draft_scope,
      draft_backup_id: sale.draft_backup_id,
      cash_session_id: sale.cash_session_id,
      rma_credit_id: sale.rma_credit_id,
      observations: sale.observations,
    };
  }
  complete(id: string): void {
    if (this.read()?.id === id) this.storage.removeItem(this.key);
  }
}

export type PdvCartItem = { product_id: string; name: string; quantity: number; unit_price: number };
// Individual cart lines are browser-only. The server still validates prices and
// aggregates inventory by product_id, while the sale retains each priced line.
export type PdvDraftItem = PdvCartItem & { subtotal?: number; row_id?: string };
export type PdvCartLine = PdvDraftItem & { row_id: string };

export function normalizeCartLines(items: readonly PdvDraftItem[]): PdvCartLine[] {
  const used = new Set<string>();
  return items.map((item, index) => {
    let id = item.row_id;
    if (typeof id !== 'string' || !/^line-\d+$/.test(id) || used.has(id)) {
      let next = index;
      while (used.has('line-' + next)) next++;
      id = 'line-' + next;
    }
    used.add(id);
    return { ...item, row_id: id };
  });
}

function nextCartLineId(items: readonly PdvCartLine[]): string {
  const used = new Set(items.map(item => item.row_id));
  let next = items.length;
  while (used.has('line-' + next)) next++;
  return 'line-' + next;
}

export function cartProductQuantity(items: readonly PdvCartItem[], productId: string): number {
  return items.reduce((sum, item) => item.product_id === productId ? sum + item.quantity : sum, 0);
}

export function recalculateCartLine<T extends PdvDraftItem>(item: T): T {
  return item.subtotal === undefined ? item : { ...item, subtotal: Math.round(item.unit_price * 100) * item.quantity / 100 };
}

export function addCartUnit(items: readonly PdvCartLine[], product: Pick<PdvCartItem, 'product_id' | 'name' | 'unit_price'>, separateLine = false): PdvCartLine[] {
  const existing = !separateLine && items.find(item => item.product_id === product.product_id && item.unit_price === product.unit_price);
  if (existing) return items.map(item => item.row_id === existing.row_id ? recalculateCartLine({ ...item, quantity: item.quantity + 1 }) : item);
  return [...items, { ...product, quantity: 1, row_id: nextCartLineId(items) }];
}

// Splitting never adds stock or changes the combined value. The new line
// can then be edited with the existing negotiated-price permission.
export function splitCartUnit(items: readonly PdvCartLine[], rowId: string): { items: PdvCartLine[]; splitRowId: string | null } {
  const selected = items.find(item => item.row_id === rowId);
  if (!selected || selected.quantity < 2) return { items: [...items], splitRowId: null };
  const splitRowId = nextCartLineId(items);
  return {
    splitRowId,
    items: items.flatMap(item => item.row_id !== rowId ? [item] : [
      recalculateCartLine({ ...item, quantity: item.quantity - 1 }),
      recalculateCartLine({ ...item, row_id: splitRowId, quantity: 1 }),
    ]),
  };
}

// Never send browser row IDs to the authoritative sale/stock RPC.
export function saleItemsFromCart(items: readonly PdvDraftItem[]): (PdvCartItem & { subtotal?: number })[] {
  return items.map(({ product_id, name, quantity, unit_price, subtotal }) => ({
    product_id, name, quantity, unit_price,
    ...(subtotal !== undefined ? { subtotal: Math.round(unit_price * 100) * quantity / 100 } : {}),
  }));
}

// Compare only business fields, not JSON key ordering or the derived subtotal.
export function saleItemsKey(items: readonly PdvCartItem[]): string {
  return JSON.stringify(items.map(({ product_id, name, quantity, unit_price }) => [product_id, name, quantity, unit_price]));
}

export type PdvCartBackup = { version: 1; id: string; savedAt: number; items: PdvCartItem[] };
// Drafts only: no customer details, payment credentials, PINs, or offline sale queue.
export class PdvCartBackupStore {
  static readonly lifetime = 24 * 60 * 60 * 1000;
  private prefix: string;
  constructor(private storage: Storage, scope: string, private now = () => Date.now()) {
    this.prefix = `distrihub:pdv-cart:${encodeURIComponent(scope)}:`;
  }
  read(id: string): PdvCartBackup | null {
    const raw = this.storage.getItem(this.prefix + id);
    if (!raw) return null;
    const backup = JSON.parse(raw) as PdvCartBackup;
    if (backup.version !== 1 || backup.id !== id || !Number.isFinite(backup.savedAt)
      || backup.savedAt > this.now() || this.now() - backup.savedAt > PdvCartBackupStore.lifetime
      || !Array.isArray(backup.items) || backup.items.length === 0 || backup.items.length > 1000
      || !backup.items.every(item => typeof item.product_id === 'string' && typeof item.name === 'string'
        && Number.isSafeInteger(item.quantity) && item.quantity > 0 && validSalePrice(item.unit_price))) return null;
    return backup;
  }
  list(): PdvCartBackup[] {
    const found: PdvCartBackup[] = [];
    const expired: string[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(this.prefix)) continue;
      const id = key.slice(this.prefix.length);
      try { const item = this.read(id); if (item) found.push(item); else expired.push(id); }
      catch { expired.push(id); }
    }
    for (const id of expired) this.remove(id);
    return found.sort((a, b) => b.savedAt - a.savedAt);
  }
  save(id: string, items: PdvCartItem[]): void {
    if (!items.length) { this.remove(id); return; }
    this.storage.setItem(this.prefix + id, JSON.stringify({version: 1, id, savedAt: this.now(),
      items: items.map(({product_id, name, quantity, unit_price}) => ({product_id, name, quantity, unit_price}))}));
  }
  remove(id: string): void { this.storage.removeItem(this.prefix + id); }
}
