import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type UsageRow = {
  provider: 'openai' | 'meta'; cost_basis: 'unknown' | 'estimated' | 'confirmed';
  currency: 'USD' | 'BRL' | null; events: number; amount: number | null;
};
type Usage = { period_days: number; pilot_messages: number; branch_usage: UsageRow[]; company_usage: UsageRow[] };

function UsageTotals({ rows }: { rows: UsageRow[] }) {
  if (!rows.length) return <p className="dh-ai-muted">Sem registros externos medidos neste período. Não representa custo zero.</p>;
  return <ul>{rows.map(row => <li key={`${row.provider}-${row.cost_basis}-${row.currency}`}>
    {row.provider === 'openai' ? 'OpenAI' : 'WhatsApp'}: {row.events} registro(s) — {row.amount === null || !row.currency
      ? 'custo não apurado'
      : `${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: row.currency, maximumFractionDigits: 6 }).format(row.amount)} (${row.cost_basis === 'confirmed' ? 'confirmado' : 'estimado'})`}
  </li>)}</ul>;
}

export default function DistriHubUsageMonitor({ companyId, branchId }: { companyId: string; branchId: string }) {
  const [result, setResult] = useState<{ scope: string; usage: Usage | null; error: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const scope = `${companyId}:${branchId}`;
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    async function load() {
      try {
        if (!supabase) throw new Error();
        const { data, error } = await supabase.rpc('distrihub_automation_usage', {
          p_company: companyId, p_branch: branchId,
        }).abortSignal(controller.signal);
        if (error || !data || !Array.isArray(data.branch_usage) || !Array.isArray(data.company_usage)) throw error ?? new Error();
        if (!controller.signal.aborted) setResult({ scope, usage: data, error: false });
      } catch {
        if (!controller.signal.aborted) setResult({ scope, usage: null, error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [scope, companyId, branchId, refresh]);
  const current = result?.scope === scope ? result : null;
  return <div className="dh-ai-config">
    <div className="dh-ai-section-title"><div><h3>Consumo e custos</h3><p>Últimos 30 dias</p></div>
      <button type="button" className="btn-secondary" disabled={!current} onClick={() => setRefresh(n => n + 1)}>Atualizar</button>
    </div>
    {!current ? <p role="status">Carregando consumo…</p> : current.error || !current.usage
      ? <p role="alert">Medição indisponível. Tente novamente.</p>
      : <>
        <p><strong>{current.usage.pilot_messages}</strong> mensagem(ns) registradas no piloto da filial.</p>
        <p className="dh-ai-muted">O canal do piloto é de teste. IA e WhatsApp reais continuam desativados.</p>
        <h4>Filial selecionada</h4><UsageTotals rows={current.usage.branch_usage} />
        <h4>Empresa (todas as filiais)</h4><UsageTotals rows={current.usage.company_usage} />
      </>}
  </div>;
}
