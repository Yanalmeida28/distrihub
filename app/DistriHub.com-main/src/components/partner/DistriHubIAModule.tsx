import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Bot, Boxes, CircleCheck, ClipboardList, LayoutDashboard, LockKeyhole, MessageCircle, PackageCheck, RefreshCw, Settings2, Wallet } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { pilotOrderRequest, type PickingOrder, type PilotOrderScope } from '../../lib/pilotOrders';
import './DistriHubIAModule.css';
import DistriHubAssistantProfile from './DistriHubAssistantProfile';

type Area = 'overview' | 'conversations' | 'picking' | 'settings';
type Counter = { label: string; value: string; area: Area; icon: typeof Boxes; unavailable?: boolean };
type Props = PilotOrderScope & {
  branchName: string;
  active: boolean;
  canPick: boolean;
  canConfigure?: boolean;
  renderConversations: (active: boolean) => ReactNode;
  renderPicking: (active: boolean) => ReactNode;
  openOrders?: () => void;
};
const countLabel = (length: number, limit: number) => length >= limit ? `${limit}+` : String(length);

export default function DistriHubIAModule({
  companyId, branchId, operatorId, credential, branchName, active, canPick, canConfigure = false,
  renderConversations, renderPicking, openOrders,
}: Props) {
  const [selected, setSelected] = useState<Area>('overview');
  const [visited, setVisited] = useState<Set<Area>>(() => new Set(['overview']));
  const [summary, setSummary] = useState<Counter[]>([]);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const area = selected === 'picking' && !canPick ? 'overview' : selected;
  const tabs = [
    { id: 'overview', label: 'Visão geral', icon: LayoutDashboard },
    { id: 'conversations', label: 'Atendimento', icon: MessageCircle },
    ...(canPick ? [{ id: 'picking', label: 'Separação', icon: Boxes }] : []),
    { id: 'settings', label: 'Configurações', icon: Settings2 },
  ] as { id: Area; label: string; icon: typeof Boxes }[];

  function navigate(next: Area) {
    if (next === 'picking' && !canPick) return;
    setSelected(next);
    setVisited(current => current.has(next) ? current : new Set(current).add(next));
  }

  useEffect(() => {
    if (!active || area !== 'overview') return;
    const controller = new AbortController();
    setLoading(true);
    setSummary([]);
    const scope = { companyId, branchId, operatorId, credential };
    const conversationCount = async () => {
      if (!supabase) throw new Error('Atendimento indisponível.');
      const { data, error } = await supabase.rpc('atendimento_workspace', {
        p_company: companyId, p_branch: branchId, p_operator: operatorId ?? null,
        p_credential: credential ?? null, p_action: 'list', p_input: { filter: 'waiting' },
      }).abortSignal(controller.signal);
      if (error || data?.channel !== 'test' || !Array.isArray(data.rows)) throw new Error('Fila indisponível.');
      return countLabel(data.rows.length, 26);
    };
    const orderCount = async (filter: string) => {
      const rows = await pilotOrderRequest<PickingOrder[]>(scope, 'list', { filter, page: 0 }, controller.signal);
      if (!Array.isArray(rows)) throw new Error('Fila indisponível.');
      return countLabel(rows.length, 51);
    };
    const metrics: (Omit<Counter, 'value'> & { request: () => Promise<string> })[] = [
      { label: 'Aguardando atendimento', icon: MessageCircle, area: 'conversations', request: conversationCount },
      ...(canPick ? [
        { label: 'Aguardando pagamento', icon: Wallet, area: 'picking' as const, request: () => orderCount('awaiting_payment') },
        { label: 'Pedidos em operação', icon: ClipboardList, area: 'picking' as const, request: () => orderCount('active') },
        { label: 'Pedidos liberados', icon: PackageCheck, area: 'picking' as const, request: () => orderCount('released') },
      ] : []),
    ];
    void Promise.allSettled(metrics.map(metric => metric.request())).then(results => {
      if (controller.signal.aborted) return;
      setSummary(metrics.map(({ label, icon, area }, index) => {
        const result = results[index];
        return { label, icon, area, value: result.status === 'fulfilled' ? result.value : '—', unavailable: result.status === 'rejected' };
      }));
      setLoading(false);
    });
    return () => controller.abort();
  }, [active, area, companyId, branchId, operatorId, credential, canPick, revision]);

  return <section className="distrihub-ai" aria-label="DistriHub IA">
    <header className="module-card dh-ai-header">
      <div className="dh-ai-identity"><span className="dh-ai-brand"><Bot size={26} aria-hidden="true" /></span><div><h2>DistriHub IA</h2><p>{branchName}</p></div></div>
      <span className="dh-ai-pilot"><span aria-hidden="true"/> Modo piloto</span>
    </header>
    <nav className="dh-ai-tabs" aria-label="Central DistriHub IA">
      {tabs.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-pressed={area === id} onClick={() => navigate(id)}><Icon size={18} aria-hidden="true" />{label}</button>)}
    </nav>
    {area === 'overview' && <>
      <section className="module-card dh-ai-overview">
        <div className="dh-ai-section-title"><div><h3>Operação da filial</h3><p>Atendimentos e pedidos encaminhados à separação.</p></div><button type="button" className="btn-secondary" disabled={loading} onClick={() => refresh(value => value + 1)}><RefreshCw size={15} aria-hidden="true"/> Atualizar</button></div>
        {loading ? <p role="status" className="dh-ai-muted">Consultando indicadores…</p> : <div className="dh-ai-metrics">
          {summary.map(({ label, value, icon: Icon, area: destination, unavailable }) => <button key={label} type="button" className="dh-ai-metric" onClick={() => navigate(destination)}>
            <Icon size={20} aria-hidden="true"/><span>{label}</span><strong>{value}</strong>{unavailable && <small>Não disponível</small>}
          </button>)}
        </div>}
        {!loading && summary.some(item => item.unavailable) && <p role="alert" className="dh-ai-muted">Alguns indicadores não puderam ser consultados. Tente atualizar.</p>}
        {!loading && summary.some(item => item.value.endsWith('+')) && <p className="dh-ai-muted">O sinal + indica que há pelo menos esse número de registros.</p>}
      </section>
      <section className="module-card dh-ai-overview">
        <h3>Fluxo de vendas</h3>
        <div className="dh-ai-flow">
          <button type="button" onClick={() => navigate('conversations')}><MessageCircle size={22} aria-hidden="true"/><span><strong>Atendimento e orçamento</strong><small>Conversas, estoque, preços e pré-venda</small></span><ArrowRight size={17} aria-hidden="true"/></button>
          {openOrders && <button type="button" onClick={openOrders}><Wallet size={22} aria-hidden="true"/><span><strong>Pagamento</strong><small>Confirmar no fluxo normal dos pedidos e do PDV</small></span><ArrowRight size={17} aria-hidden="true"/></button>}
          {canPick && <button type="button" onClick={() => navigate('picking')}><Boxes size={22} aria-hidden="true"/><span><strong>Separação e conferência</strong><small>Separar, conferir e liberar pedidos elegíveis</small></span><ArrowRight size={17} aria-hidden="true"/></button>}
        </div>
        <div className="dh-ai-note"><LockKeyhole size={16} aria-hidden="true"/><p>A separação depende de pagamento confirmado ou venda faturada autorizada.</p></div>
      </section>
      <section className="module-card dh-ai-overview dh-ai-status">
        <div><h3>Automação</h3><p>Canal de teste ativo. IA e WhatsApp real ainda não conectados.</p></div>
        <button type="button" className="btn-secondary" onClick={() => navigate('settings')}><Settings2 size={16} aria-hidden="true"/> Ver configurações</button>
      </section>
    </>}
    {visited.has('conversations') && <div hidden={area !== 'conversations'}>{renderConversations(active && area === 'conversations')}</div>}
    {canPick && visited.has('picking') && <div hidden={area !== 'picking'}>{renderPicking(active && area === 'picking')}</div>}
    {area === 'settings' && <>
      {canConfigure ? <DistriHubAssistantProfile companyId={companyId} branchId={branchId} branchName={branchName} active={active} /> : <p className="dh-ai-muted">Somente o proprietário pode personalizar o assistente.</p>}
      <section className="module-card dh-ai-overview">
      <h3>Configuração da automação</h3>
      <div className="dh-ai-config">
        <div><MessageCircle size={21} aria-hidden="true"/><span><strong>Canal de teste</strong><small>Mensagens internas, sem envio ao WhatsApp.</small></span><span className="dh-ai-chip">Ativo</span></div>
        <div><Bot size={21} aria-hidden="true"/><span><strong>Assistente com IA</strong><small>Aguardando integração e autorização para ativação.</small></span><span className="dh-ai-chip dh-ai-chip-muted">Desativado</span></div>
        <div><MessageCircle size={21} aria-hidden="true"/><span><strong>WhatsApp Business</strong><small>A conexão oficial ainda não foi autorizada.</small></span><span className="dh-ai-chip dh-ai-chip-muted">Não conectado</span></div>
        <div><Wallet size={21} aria-hidden="true"/><span><strong>Pagamento</strong><small>PIX/cartão confirmado no PDV ou faturamento autorizado.</small></span><span className="dh-ai-chip">Manual</span></div>
        <div><CircleCheck size={21} aria-hidden="true"/><span><strong>Estoque e separação</strong><small>Usam as regras existentes de pré-venda e conferência.</small></span><span className="dh-ai-chip">Integrados</span></div>
      </div>
      <div className="dh-ai-note"><LockKeyhole size={16} aria-hidden="true"/><p>A ativação externa será disponibilizada após a validação do piloto. Nenhuma mensagem ou pagamento será enviado automaticamente nesta fase.</p></div>
    </section></>}
  </section>;
}
