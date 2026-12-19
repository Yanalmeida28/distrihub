import React, { useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, Package, TrendingUp } from 'lucide-react';
import { useSessionDraftState } from '../../hooks/useSessionDraft';
import { money } from '../../utils';
import type { PartnerProduct, PartnerSale } from '../../types';
import { analyzeReplenishment } from '../../lib/replenishmentAnalysis';

export function ReplenishmentSubTab({ products, sales, selectedBranchId, onReplenishStock }: {
  products: PartnerProduct[];
  sales: PartnerSale[];
  selectedBranchId: string | null;
  onReplenishStock: (productId: string, branchId: string, quantity: number, unitCost?: number | null, reason?: string) => Promise<{ newStock: number }>;
}) {
  const [selectedProduct, setSelectedProduct] = useSessionDraftState<PartnerProduct | null>('replenishment:product', null);
  const [quantity, setQuantity] = useSessionDraftState('replenishment:quantity', '');
  const [unitCost, setUnitCost] = useSessionDraftState('replenishment:unit-cost', '');
  const [reason, setReason] = useSessionDraftState('replenishment:reason', '');
  const [expandedClass, setExpandedClass] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const abcAnalysis = useMemo(() => analyzeReplenishment(products, sales), [products, sales]);

  const lowStockHighDemand = abcAnalysis.filter(
    (p) => p.stock <= (p.minStock || 0) && p.totalSold > 0,
  );
  const criticalAlerts = abcAnalysis.filter(
    (p) => p.abcClass === 'A' && p.stock <= (p.minStock || 0),
  );
  const classA = abcAnalysis.filter((p) => p.abcClass === 'A');
  const classB = abcAnalysis.filter((p) => p.abcClass === 'B');
  const classC = abcAnalysis.filter((p) => p.abcClass === 'C');
  const classUnclassified = abcAnalysis.filter((p) => p.abcClass === 'N');



  const replenishLock = useRef(false);
  async function handleReplenish(e: React.FormEvent) {
    e.preventDefault();
    if (replenishLock.current) return;
    if (!selectedProduct || !selectedBranchId) {
      setError('Selecione uma filial e um produto válidos.');
      return;
    }
    const parsedQuantity = Number(quantity);
    const parsedCost = unitCost.trim() ? Number(unitCost) : null;
    if (!Number.isInteger(parsedQuantity) || parsedQuantity <= 0) {
      setError('Informe uma quantidade inteira maior que zero.');
      return;
    }
    if (parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setError('Informe um custo unitário válido.');
      return;
    }
    replenishLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await onReplenishStock(selectedProduct.id, selectedBranchId, parsedQuantity, parsedCost, reason);
      setSuccess(`${selectedProduct.name} reposto com sucesso. Novo estoque: ${result.newStock}.`);
      setSelectedProduct(null);
      setQuantity(''); setUnitCost(''); setReason('');
    } catch (saveError) {
      console.error('Falha ao salvar reposição de estoque.', saveError);
      setError(saveError && typeof saveError === 'object' && 'message' in saveError
        ? String(saveError.message)
        : 'Não foi possível salvar a reposição.');
    } finally {
      replenishLock.current = false;
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="admin-permissions-info">
        <Activity size={16} />
        <span>
          Análise preditiva de reposição baseada na Curva ABC de vendas. Itens Classe A com estoque baixo são prioridade de reposição.
        </span>
      </div>

      {criticalAlerts.length > 0 && (
        <div className="replenishment-critical-banner">
          <AlertTriangle size={20} />
          <div>
            <strong>{criticalAlerts.length} produto(s) Classe A com estoque crítico!</strong>
            <span>Reponha urgentemente para não perder vendas de alto giro.</span>
          </div>
        </div>
      )}

      {success && <div className="sent-message" role="status">{success}</div>}
      {error && !selectedProduct && <div className="branch-action-error" role="alert">{error}</div>}

      <div className="report-cards replenishment-kpi-grid">
        <div className="report-card">
          <small><TrendingUp size={13} /> Itens Classe A (Alto Giro)</small>
          <strong className="text-green">{classA.length}</strong>
          <small>70% da receita</small>
        </div>
        <div className="report-card">
          <small><Activity size={13} /> Itens Classe B (Médio Giro)</small>
          <strong style={{ color: '#B45309' }}>{classB.length}</strong>
          <small>20% da receita</small>
        </div>
        <div className="report-card">
          <small><Package size={13} /> Itens Classe C (Baixo Giro)</small>
          <strong style={{ color: '#7bc8ff' }}>{classC.length}</strong>
          <small>10% da receita</small>
        </div>
        <div className="report-card">
          <small><AlertTriangle size={13} /> Alertas de Reposição</small>
          <strong className="text-red">{lowStockHighDemand.length}</strong>
          <small>estoque baixo + demanda</small>
        </div>
      </div>

      <h4 className="report-section-title">
        <AlertTriangle size={16} /> Alertas de Reposição — Baixo Estoque & Alta Demanda
      </h4>
      {lowStockHighDemand.length === 0 ? (
        <p className="admin-empty-hint">Nenhum alerta de reposição no momento. Todos os produtos com demanda estão com estoque adequado.</p>
      ) : (
        <div className="stock-table-wrap replenishment-alert-table">
          <table className="rma-table">
            <thead>
              <tr>
                <th>Produto</th><th>SKU</th><th>Classe ABC</th><th>Estoque</th><th>Mínimo</th><th>Vendidos</th><th>Receita</th><th>Recomendação</th><th>Ação</th>
              </tr>
            </thead>
            <tbody>
              {lowStockHighDemand.map((p) => {
                const suggestedQty = Math.max(p.totalSold, p.minStock * 2) - p.stock;
                return (
                  <tr key={p.id} className={p.abcClass === 'A' ? 'replenishment-row-critical' : ''}>
                    <td><strong>{p.name}</strong></td>
                    <td>{p.sku ?? '—'}</td>
                    <td>
                      <span className={`rma-status-badge status-${p.abcClass === 'A' ? 'success' : p.abcClass === 'B' ? 'warning' : 'info'}`}>
                        Classe {p.abcClass}
                      </span>
                    </td>
                    <td className={p.stock <= 0 ? 'stock-empty-value' : 'stock-low-value'}><strong>{p.stock}</strong></td>
                    <td>{p.minStock}</td>
                    <td>{p.totalSold}</td>
                    <td>{money.format(p.revenue)}</td>
                    <td>
                      <span className="replenishment-suggestion">
                        Repor {suggestedQty > 0 ? `+${suggestedQty}` : '—'} un.
                      </span>
                    </td>
                    <td><button type="button" className="module-submit-btn compact" onClick={() => { setSelectedProduct(products.find((product) => product.id === p.id) ?? null); setError(null); setSuccess(null); }}>Repor estoque</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selectedProduct && (
        <div className="modal-overlay replenishment-modal-overlay" onClick={() => !saving && setSelectedProduct(null)}>
          <form className="modal-card replenishment-modal" onSubmit={handleReplenish} onClick={(event) => event.stopPropagation()}>
            <div className="modal-header"><h4>Repor estoque</h4><button type="button" className="modal-close" onClick={() => !saving && setSelectedProduct(null)} aria-label="Fechar">×</button></div>
            <div className="modal-body replenishment-modal-body">
              <label>Produto<input value={selectedProduct.name} readOnly /></label>
              <label>Estoque atual<input value={selectedProduct.stock} readOnly /></label>
              <label>Quantidade a repor<input type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} required autoFocus /></label>
              <label>Custo unitário (opcional)<input type="number" min="0" step="0.01" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} placeholder="Não alterar custo" /></label>
              <label>Observação / motivo<textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} placeholder="Ex.: Compra do fornecedor" /></label>
              {error && <div className="branch-action-error" role="alert">{error}</div>}
            </div>
            <div className="replenishment-modal-footer"><button type="button" className="rma-advance-btn" onClick={() => setSelectedProduct(null)} disabled={saving}>Cancelar</button><button type="submit" className="module-submit-btn" disabled={saving}>{saving ? 'Salvando...' : 'Concluir e Salvar'}</button></div>
          </form>
        </div>
      )}

      <h4 className="report-section-title">
        <TrendingUp size={16} /> Análise Completa — Curva ABC de Vendas
      </h4>
      {abcAnalysis.length === 0 ? (
        <p className="admin-empty-hint">Nenhuma venda registrada para análise. Conclua vendas no PDV para gerar dados preditivos.</p>
      ) : (
        <>
        <div className="replenishment-class-cards">
          {([
            { label: 'A', description: 'Alto Giro', items: classA },
            { label: 'B', description: 'Médio Giro', items: classB },
            { label: 'C', description: 'Baixo Giro', items: classC },
            { label: 'N', description: 'Sem receita registrada', items: classUnclassified },
          ] as const).map(({ label, description, items }) => (
            <section key={label} className={`replenishment-class-card replenishment-class-${label.toLowerCase()}`} aria-label={`Produtos Classe ${label}`}>
              <button type="button" className="replenishment-class-header" aria-expanded={expandedClass === label}
                aria-controls={`abc-products-${label}`} onClick={() => setExpandedClass(current => current === label ? null : label)}>
                <div><h5>{label === 'N' ? 'Sem classificação' : `Classe ${label}`}</h5><span>{description}</span></div>
                <span className="replenishment-class-count">{items.length} {items.length === 1 ? 'produto' : 'produtos'}</span>
                <span className="replenishment-class-toggle" aria-hidden="true">{expandedClass === label ? '−' : '+'}</span>
              </button>
              <div id={`abc-products-${label}`} hidden={expandedClass !== label}>
              {expandedClass === label && (items.length === 0 ? <p className="admin-empty-hint">Nenhum produto nesta classe.</p> : (
                <div className="replenishment-class-products">
                  {items.map((p) => {
                    const lowStock = p.stock <= (p.minStock || 0);
                    const suggestedQty = Math.max(p.totalSold, p.minStock * 2) - p.stock;
                    return (
                      <article key={p.id} className="replenishment-product-card">
                        <div className="replenishment-product-heading">
                          <div><strong>{p.name}</strong><small>SKU: {p.sku || '—'}</small></div>
                          <span className={`rma-status-badge ${p.stock <= 0 ? 'stock-empty' : lowStock ? 'stock-low' : 'stock-ok'}`}>
                            {p.stock <= 0 ? 'Sem estoque' : lowStock ? 'Baixo' : 'OK'}
                          </span>
                        </div>
                        <dl className="replenishment-product-stats">
                          <div><dt>Estoque</dt><dd className={lowStock ? 'stock-low-value' : ''}>{p.stock}</dd></div>
                          <div><dt>Mínimo</dt><dd>{p.minStock}</dd></div>
                          <div><dt>Vendidos</dt><dd>{p.totalSold}</dd></div>
                          <div><dt>Receita</dt><dd>{money.format(p.revenue)}</dd></div>
                        </dl>
                        {lowStock && p.totalSold > 0 && suggestedQty > 0 && <p className="replenishment-suggestion">Reposição sugerida: +{suggestedQty} un.</p>}
                        <button type="button" className="module-submit-btn" onClick={() => { setSelectedProduct(products.find((product) => product.id === p.id) ?? null); setError(null); setSuccess(null); }}>Repor estoque</button>
                      </article>
                    );
                  })}
                </div>
              ))}
              </div>
            </section>
          ))}
        </div>
        <div className="stock-table-wrap replenishment-analysis-table">
          <table className="rma-table">
            <thead>
              <tr>
                <th>Produto</th><th>SKU</th><th>Classe</th><th>Vendidos</th><th>Receita</th><th>% Acum.</th><th>Estoque</th><th>Status</th><th>Ação</th>
              </tr>
            </thead>
            <tbody>
              {abcAnalysis.map((p) => (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong></td>
                  <td>{p.sku ?? '—'}</td>
                  <td>
                    <span className={`rma-status-badge status-${p.abcClass === 'A' ? 'success' : p.abcClass === 'B' ? 'warning' : 'info'}`}>
                      {p.abcClass === 'N' ? 'Sem receita' : p.abcClass}
                    </span>
                  </td>
                  <td>{p.totalSold}</td>
                  <td>{money.format(p.revenue)}</td>
                  <td>{p.cumulativePct.toFixed(1)}%</td>
                  <td>{p.stock}</td>
                  <td>
                    {p.stock === 0 ? (
                      <span className="rma-status-badge stock-empty">Sem estoque</span>
                    ) : p.stock <= (p.minStock || 0) ? (
                      <span className="rma-status-badge stock-low">Baixo</span>
                    ) : (
                      <span className="rma-status-badge stock-ok">OK</span>
                    )}
                  </td>
                  <td><button type="button" className="module-submit-btn compact" onClick={() => { setSelectedProduct(products.find((product) => product.id === p.id) ?? null); setError(null); setSuccess(null); }}>Repor estoque</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
