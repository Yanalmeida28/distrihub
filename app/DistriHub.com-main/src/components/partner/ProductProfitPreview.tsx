import { money } from '../../utils';
import { positiveProductAmountCents, productProfitMetrics } from '../../lib/productProfit';

const percent = (value: number) => `${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

export function ProductProfitPreview({ cost, retail, wholesale, premium }: { cost: string; retail: string; wholesale: string; premium: string }) {
  if (positiveProductAmountCents(cost) === null) {
    return <section className="product-profit-preview" aria-label="Indicadores de rentabilidade">
      <p className="product-profit-cost-notice" role="status">Informe um custo válido maior que zero para calcular a rentabilidade.</p>
    </section>;
  }

  const tiers = [{ label: 'Varejo', price: retail }, { label: 'Atacado', price: wholesale }];
  if (positiveProductAmountCents(premium) !== null) tiers.push({ label: 'Premium', price: premium });

  return <section className="product-profit-preview" aria-label="Indicadores de rentabilidade">
    <div className="product-profit-grid">
      {tiers.map(({ label, price }) => {
        const metrics = productProfitMetrics(cost, price);
        const tone = metrics && metrics.grossProfit < 0 ? ' is-loss' : metrics && metrics.grossProfit > 0 ? ' is-profit' : '';
        return <div key={label} className={`product-profit-card${tone}`} role="group" aria-label={`Rentabilidade no ${label.toLowerCase()}`}>
          <h5>{label}</h5>
          <dl>
            <div><dt>Markup sobre o custo</dt><dd>{metrics ? percent(metrics.markup) : '—'}</dd></div>
            <div><dt>Margem bruta sobre a venda</dt><dd>{metrics ? percent(metrics.grossMargin) : '—'}</dd></div>
            <div className="product-profit-total"><dt>Lucro bruto por unidade</dt><dd>{metrics ? money.format(metrics.grossProfit) : '—'}</dd></div>
          </dl>
          {!metrics && <small>Informe um preço de venda maior que zero.</small>}
          {metrics && metrics.grossProfit < 0 && <small className="product-profit-loss">Preço de venda abaixo do custo.</small>}
          {metrics && metrics.grossProfit === 0 && <small>Preço de venda igual ao custo.</small>}
        </div>;
      })}
    </div>
    <p>Lucro bruto estimado, antes de taxas, impostos, comissões e despesas. Os indicadores não alteram os preços.</p>
  </section>;
}
