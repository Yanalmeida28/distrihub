import type { PartnerProduct } from '../types';

export function normalizeProductName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function findProductNameDuplicates<T extends Pick<PartnerProduct, 'id' | 'user_id' | 'branch_id' | 'name'>>(
  products: T[],
  name: string,
  companyId: string,
  branchId: string,
  excludeProductId?: string,
): T[] {
  const normalizedName = normalizeProductName(name);
  if (!normalizedName) return [];

  return products.filter((product) =>
    product.id !== excludeProductId &&
    product.user_id === companyId &&
    product.branch_id === branchId &&
    normalizeProductName(product.name) === normalizedName,
  );
}
