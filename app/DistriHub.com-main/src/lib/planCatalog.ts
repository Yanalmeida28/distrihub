export const planCatalog = {
  basico: { name: 'Básico', price: 49.90, branches: 1, devices: 3, extraBranchPrice: 0 },
  profissional: { name: 'Profissional', price: 129.90, branches: 3, devices: 5, extraBranchPrice: 0 },
  enterprise: { name: 'Enterprise', price: 249.90, branches: 5, devices: 8, extraBranchPrice: 39.90 },
} as const;

export const planIds = ['basico', 'profissional', 'enterprise'] as const;

export const planPresentation = {
  basico: {
    features: [
      'PDV, caixa, pedidos e histórico de vendas',
      'Cadastros, etiquetas e tabelas de preços',
      'Ordens de serviço com termo de garantia',
      'Relatórios simples e ajustes de impressão',
      'Configurações e suporte',
    ],
  },
  profissional: {
    features: [
      'Tudo do Básico',
      'Estoque, financeiro e entregas',
      'RMA, emissão fiscal e administrativo',
      'CRM, cupons de desconto e relatórios avançados',
      'Tema do painel, foto ou logo da empresa e cupom não fiscal',
    ],
  },
  enterprise: {
    features: [
      'Tudo do Profissional',
      'Personalização completa do painel, catálogo e PDV',
      'Suporte prioritário',
    ],
  },
} as const;

export function planHighlights(planId: (typeof planIds)[number]) {
  const { branches, devices, extraBranchPrice } = planCatalog[planId];
  const branchLimit = branches === 1 ? '1 filial' : `Até ${branches} filiais`;
  const limits = [branchLimit, `${devices} dispositivos simultâneos por filial`];
  if (extraBranchPrice > 0) {
    const price = extraBranchPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    limits.push(`Filial adicional por ${price}/mês`);
  }
  return [...limits, ...planPresentation[planId].features];
}
