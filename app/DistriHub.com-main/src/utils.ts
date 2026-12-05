import type { CartItem } from './types';
import { WHATSAPP_NUMBER } from './data';

export const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export const MIN_NEW_PASSWORD_LENGTH = 8;

export function newPasswordError(password: string): string | null {
  return Array.from(password).length < MIN_NEW_PASSWORD_LENGTH
    ? `Use pelo menos ${MIN_NEW_PASSWORD_LENGTH} caracteres na nova senha.`
    : null;
}

export function passwordSaveError(error: { code?: string; message: string; reasons?: readonly string[] }): string {
  if (error.code !== 'weak_password') return error.message;
  if (error.reasons?.includes('pwned')) return 'Essa senha apareceu em um vazamento. Escolha outra senha.';
  if (error.reasons?.includes('characters')) return 'Use uma senha com letras maiúsculas e minúsculas, números e símbolos.';
  if (error.reasons?.includes('length')) return 'A senha é muito curta. Escolha uma senha mais longa.';
  return 'Essa senha é fraca ou apareceu em um vazamento. Escolha outra senha.';
}

export function formatCivilDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

export function normalizeDocument(value: string): string {
  return value.replace(/\D/g, '');
}

export function formatCpf(value: string): string {
  const digits = normalizeDocument(value).slice(0, 11);
  return digits.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
}

export function formatCnpj(value: string): string {
  const digits = normalizeDocument(value).slice(0, 14);
  return digits.replace(/(\d{2})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1/$2').replace(/(\d{4})(\d{1,2})$/, '$1-$2');
}

function hasValidCheckDigits(value: string, weights: number[]): boolean {
  const sum = weights.reduce((total, weight, index) => total + Number(value[index]) * weight, 0);
  const digit = (sum * 10) % 11;
  return (digit === 10 ? 0 : digit) === Number(value[weights.length]);
}

export function isValidCpf(value: string): boolean {
  const digits = normalizeDocument(value);
  if (digits.length !== 11 || /^([0-9])\1+$/.test(digits)) return false;
  return hasValidCheckDigits(digits, [10, 9, 8, 7, 6, 5, 4, 3, 2]) && hasValidCheckDigits(digits, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
}

export function isValidCnpj(value: string): boolean {
  const digits = normalizeDocument(value);
  if (digits.length !== 14 || /^([0-9])\1+$/.test(digits)) return false;
  return hasValidCheckDigits(digits, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) && hasValidCheckDigits(digits, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
}

export function generateOrderId(): string {
  const ts = Date.now().toString(36).toUpperCase().slice(-6);
  const rand = Math.random().toString(36).toUpperCase().slice(2, 6);
  return `DH-${ts}${rand}`;
}

export function formatWhatsAppMessage(
  cart: CartItem[],
  businessName: string,
  city: string,
  total: number,
  orderId?: string,
  paymentMethod?: string,
  deliveryMethod?: string,
): string {
  const oid = orderId ?? generateOrderId();
  const lines = cart.map(
    (item, idx) =>
      `${idx + 1}. ${item.quantity}x ${item.name}\n   SKU: ${item.sku}\n   Subtotal: ${money.format(item.price * item.quantity)}`,
  );
  const paymentLabel: Record<string, string> = {
    pix: 'PIX Instantâneo',
    cartao: 'Cartão de Crédito',
    faturado: 'Faturado no Limite B2B',
    rma: 'Crédito de RMA',
  };
  const deliveryLabel: Record<string, string> = {
    balcao: 'Retirada no Balcão',
    motoboy: 'Entrega Rápida por Motoboy',
    rota_manha: 'Rota Agendada — Manhã',
    rota_tarde: 'Rota Agendada — Tarde',
  };
  const sections = [
    'Olá, DistriHub! Gostaria de enviar um pedido.',
    '',
    `*Pedido Nº: ${oid}*`,
    `Assistência/Técnico: ${businessName}`,
    `Cidade: ${city}`,
  ];
  if (paymentMethod) sections.push(`Pagamento: ${paymentLabel[paymentMethod] ?? paymentMethod}`);
  if (deliveryMethod) sections.push(`Entrega: ${deliveryLabel[deliveryMethod] ?? deliveryMethod}`);
  sections.push('', '*Itens do pedido:*', lines.join('\n'), '', `*Total do pedido: ${money.format(total)}*`);
  if (paymentMethod === 'pix') {
    sections.push('', 'Solicite a chave PIX ao estabelecimento antes de realizar o pagamento.');
  }
  sections.push('', `Pedido enviado via Catálogo B2B DistriHub`);
  return sections.join('\n');
}

export function openWhatsApp(message: string, phoneNumber?: string | null): void {
  const targetPhone = (phoneNumber ?? WHATSAPP_NUMBER).replace(/\D/g, '');
  const base = targetPhone
    ? `https://wa.me/${targetPhone}?text=`
    : 'https://wa.me/?text=';

  const target = `${base}${encodeURIComponent(message)}`;
  window.open(target, '_blank', 'noopener,noreferrer');
}

export function copyToClipboard(text: string): boolean {
  try {
    navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
