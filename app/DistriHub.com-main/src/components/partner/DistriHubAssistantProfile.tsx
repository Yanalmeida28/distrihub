import { useEffect, useRef, useState } from 'react';
import { Bot } from 'lucide-react';
import DistriHubUsageMonitor from './DistriHubUsageMonitor';
import { supabase } from '../../lib/supabase';
import type { PilotOrderScope } from '../../lib/pilotOrders';

type Profile = {
  name: string; tone: 'professional' | 'friendly' | 'direct'; greeting: string;
  hours: string; business_notes: string; allow_stock: boolean; allow_quote: boolean;
};
const initial: Profile = { name: '', tone: 'professional', greeting: '', hours: '', business_notes: '', allow_stock: false, allow_quote: false };

export default function DistriHubAssistantProfile({ companyId, branchId, branchName, active }: PilotOrderScope & { branchName: string; active: boolean }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, reload] = useState(0);
  const saveRequest = useRef<AbortController | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setProfile(null); setError(''); setNotice(''); setSaving(false);
    async function load() {
      try {
        if (!supabase) throw new Error();
        const { data, error: failure } = await supabase.rpc('distrihub_ai_profile', {
          p_company: companyId, p_branch: branchId, p_operator: null, p_credential: null, p_action: 'get', p_input: {},
        }).abortSignal(controller.signal);
        if (failure) throw failure;
        if (!controller.signal.aborted) setProfile(data ?? initial);
      } catch {
        if (!controller.signal.aborted) setError('Não foi possível carregar a configuração. Tente novamente.');
      }
    }
    void load();
    return () => { controller.abort(); saveRequest.current?.abort(); pending.current = false; };
  }, [companyId, branchId, active, revision]);

  function update<K extends keyof Profile>(key: K, value: Profile[K]) {
    setNotice(''); setError('');
    setProfile(current => current ? { ...current, [key]: value, ...(key === 'allow_stock' && !value ? { allow_quote: false } : {}) } : current);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!active || !profile?.name.trim() || pending.current || !supabase) return;
    const controller = new AbortController();
    saveRequest.current = controller; pending.current = true; setSaving(true); setNotice(''); setError('');
    try {
      const {data, error: failure} = await supabase.rpc('distrihub_ai_profile', {
        p_company: companyId, p_branch: branchId, p_operator: null, p_credential: null, p_action: 'save', p_input: profile,
      }).abortSignal(controller.signal);
      if (failure || !data) throw failure ?? new Error();
      if (!controller.signal.aborted) { setProfile(data); setNotice('Personalização salva nesta filial.'); }
    } catch {
      if (!controller.signal.aborted) setError('Não foi possível salvar. Confira os dados e tente novamente.');
    } finally {
      if (saveRequest.current === controller) { pending.current = false; saveRequest.current = null; setSaving(false); }
    }
  }
  if (!active) return null;
  const name = profile?.name.trim() || 'Assistente virtual';
  const defaultGreeting = profile?.tone === 'friendly' ? 'Olá! Tudo bem?' : profile?.tone === 'direct' ? 'Olá!' : 'Olá, seja bem-vindo!';
  return <section className="module-card dh-ai-overview dh-ai-profile">
    <div className="dh-ai-section-title"><div><h3>Personalizar assistente</h3><p>{branchName}</p></div><span className="dh-ai-chip dh-ai-chip-muted">IA desativada</span></div>
    {error && <p role="alert" className="dh-ai-muted">{error}</p>}
    {!profile ? error ? <button type="button" className="btn-secondary" onClick={() => reload(n => n + 1)}>Tentar novamente</button> : <p role="status">Carregando configuração…</p> :
      <form className="dh-ai-profile-form" onSubmit={save}>
        <fieldset disabled={saving}>
          <label>Nome do assistente<input required value={profile.name} maxLength={60} onChange={e=>update('name',e.target.value)} placeholder="Ex.: Sofia" /></label>
          <label>Estilo de atendimento<select value={profile.tone} onChange={e=>update('tone',e.target.value as Profile['tone'])}>
            <option value="professional">Profissional</option><option value="friendly">Amigável</option><option value="direct">Direto e objetivo</option>
          </select></label>
          <label>Mensagem de boas-vindas<textarea value={profile.greeting} maxLength={500} onChange={e=>update('greeting',e.target.value)} rows={3} placeholder="Deixe vazio para usar a saudação padrão" /></label>
          <label>Horário de atendimento humano<textarea value={profile.hours} maxLength={300} onChange={e=>update('hours',e.target.value)} rows={2} placeholder="Ex.: segunda a sábado, das 8h às 18h" /></label>
          <label>Informações da empresa (entrega, retirada e garantia)<textarea value={profile.business_notes} maxLength={1500} onChange={e=>update('business_notes',e.target.value)} rows={4} /></label>
          <div className="dh-ai-config">
            <label className="dh-ai-permission"><input type="checkbox" checked={profile.allow_stock} onChange={e=>update('allow_stock',e.target.checked)} /> Permitir consulta de estoque e preços</label>
            <label className="dh-ai-permission"><input type="checkbox" disabled={!profile.allow_stock} checked={profile.allow_quote} onChange={e=>update('allow_quote',e.target.checked)} /> Permitir elaboração de orçamento</label>
          </div>
          <div className="dh-ai-profile-preview"><Bot size={21} aria-hidden="true"/><div><strong>{name}</strong><small>Prévia da mensagem</small><p>{profile.greeting.trim() || `${defaultGreeting} Sou ${name}, assistente virtual de ${branchName}. Como posso ajudar?`}</p></div></div>
          <p className="dh-ai-muted">As preferências são salvas para uso futuro. Atendimento humano permanece disponível. Não são enviados pedidos, mensagens, descontos nem pagamentos automaticamente.</p>
          <button type="submit" className="btn-primary" disabled={saving || !profile.name.trim()}>{saving?'Salvando…':'Salvar personalização'}</button>
        </fieldset>
      </form>}
    {notice && <p role="status">{notice}</p>}
    <DistriHubUsageMonitor key={`${companyId}:${branchId}`} companyId={companyId} branchId={branchId} />
  </section>;
}
