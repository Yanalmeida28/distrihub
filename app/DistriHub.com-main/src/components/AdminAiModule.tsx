import { useEffect, useRef, useState } from 'react';
import type { AdminCompany } from '../types';
import { supabase } from '../lib/supabase';

type CompanySettings = {company_id:string;enabled:boolean;monthly_request_limit:number;monthly_budget_microusd:number};
type Usage = {company_id:string;requests:number;charged_microusd:number;pending_provider:number};
type AdminState = {budgetMicrousd:number;companies:CompanySettings[];usage:Usage[]};
const currency=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD',maximumFractionDigits:6});
const asUsd=(micros:number)=>currency.format(micros/1_000_000);
const asInput=(micros:number)=>String(micros/1_000_000);
function asMicros(value:string) {
  const normalized=value.trim().replace(',','.');
  if(!/^\d+(\.\d{1,6})?$/.test(normalized)||Number(normalized)>1_000_000) throw new Error('Informe um orçamento em USD com até seis casas decimais.');
  return Math.round(Number(normalized)*1_000_000);
}
const message=(cause:unknown)=>cause instanceof Error?cause.message:'Não foi possível salvar ou consultar os controles de IA.';

export function AdminAiModule({ companies }: { companies:AdminCompany[] }) {
  const [search,setSearch]=useState('');
  const [state,setState]=useState<AdminState|null>(null);
  const [selected,setSelected]=useState('');
  const [globalBudget,setGlobalBudget]=useState('0');
  const [budget,setBudget]=useState('0');
  const [limit,setLimit]=useState('0');
  const [enabled,setEnabled]=useState(false);
  const [busy,setBusy]=useState(true);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const lock=useRef(false);
  const selectedCompany=companies.find(company=>company.user_id===selected);
  const settings=new Map(state?.companies.map(company=>[company.company_id,company]));
  const usage=new Map(state?.usage.map(row=>[row.company_id,row]));
  const eligible=companies.filter((company):company is AdminCompany & {user_id:string}=>Boolean(company.user_id));
  const filtered=eligible.filter(company=>company.business_name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
  const total=state?.usage.reduce((sum,row)=>sum+row.charged_microusd,0)??0;

  useEffect(()=>{
    let active=true;
    void readAdmin().then(data=>{
      if(active){setState(data);setGlobalBudget(asInput(data.budgetMicrousd));}
    }).catch(cause=>{if(active)setError(message(cause));}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[]);

  async function run(work:()=>Promise<void>) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setNotice('');setError('');
    try {await work();}
    catch(cause){setError(message(cause));}
    finally {lock.current=false;setBusy(false);}
  }
  function edit(companyId:string) {
    const current=settings.get(companyId);
    setSelected(companyId);setEnabled(current?.enabled??false);
    setLimit(String(current?.monthly_request_limit??0));setBudget(asInput(current?.monthly_budget_microusd??0));setNotice('');setError('');
  }
  async function refresh() {
    const current=await readAdmin();
    setState(current);setGlobalBudget(asInput(current.budgetMicrousd));
  }
  async function save(companyId:string|null) {
    if(!supabase) throw new Error('Supabase indisponível.');
    if(companyId && (!/^\d+$/.test(limit)||Number(limit)>1_000_000)) throw new Error('Informe um limite inteiro de 0 a 1.000.000 consultas.');
    const {error:failure}=await supabase.rpc('distrihub_ai_admin_save',{
      p_company_id:companyId,p_enabled:companyId?enabled:null,p_request_limit:companyId?Number(limit):null,
      p_budget:asMicros(companyId?budget:globalBudget),
    });
    if(failure) throw failure;
    setNotice('Configuração salva.');
    try { await refresh(); } catch { setError('Configuração salva. Atualize para conferir o estado mais recente.'); }
  }

  return <section className="module-card admin-ai" aria-label="Gerenciamento DistriHub IA">
    <h2>DistriHub IA</h2>
    <p>OpenAI, WhatsApp e Telegram estão desativados. As credenciais são configuradas exclusivamente no servidor.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="otp-error-msg">{error}</p>}
    {busy&&!state&&<p role="status">Carregando configurações…</p>}
    <button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>void run(refresh)}>Atualizar consumo</button>
    {state&&<>
      <section className="module-card">
        <h3>Consumo e limites</h3>
        <p>Consumo contabilizado no mês {asUsd(total)}. O valor inclui reservas ainda pendentes de confirmação.</p>
        <form className="personalization-fields" onSubmit={event=>{event.preventDefault();void run(()=>save(null));}}>
          <label>Orçamento global mensal (USD)<input inputMode="decimal" required value={globalBudget} disabled={busy} onChange={event=>setGlobalBudget(event.target.value)}/></label>
          <button type="submit" className="module-submit-btn" disabled={busy}>Salvar orçamento global</button>
        </form>
      </section>
      <section className="module-card">
        <h3>Empresas ({filtered.length})</h3>
        <label htmlFor="admin-ai-search">Buscar empresa</label>
        <input id="admin-ai-search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Nome da empresa"/>
        {selectedCompany&&<form className="module-card" onSubmit={event=>{event.preventDefault();void run(()=>save(selected));}}>
          <h4>{selectedCompany.business_name}</h4>
          <label className="checkbox-label"><input type="checkbox" checked={enabled} disabled={busy} onChange={event=>setEnabled(event.target.checked)}/> Habilitar consultas do ERP</label>
          <div className="personalization-fields">
            <label>Limite mensal de consultas<input type="number" min={0} max={1000000} step={1} required value={limit} disabled={busy} onChange={event=>setLimit(event.target.value)}/></label>
            <label>Orçamento mensal da empresa (USD)<input inputMode="decimal" required value={budget} disabled={busy} onChange={event=>setBudget(event.target.value)}/></label>
          </div>
          <button type="submit" className="module-submit-btn" disabled={busy}>Salvar acesso da empresa</button>
        </form>}
        {filtered.length===0&&<p>Nenhuma empresa encontrada.</p>}
        <div style={{display:'grid',gap:8,marginTop:12}}>
          {filtered.map(company=>{
            const id=company.user_id,current=settings.get(id),used=usage.get(id);
            return <div key={id} className="module-card">
              <strong>{company.business_name}</strong>
              <p>Plano {company.subscription_plan??'não informado'} · {current?.enabled?'Consultas habilitadas':'Consultas desativadas'}</p>
              <p>{used?.requests??0} de {current?.monthly_request_limit??0} consultas no mês · {asUsd(used?.charged_microusd??0)} contabilizados</p>
              {!!used?.pending_provider&&<p>{used.pending_provider} operações do fornecedor pendentes de reconciliação.</p>}
              <button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>edit(id)}>Configurar acesso</button>
            </div>;
          })}
        </div>
      </section>
    </>}
  </section>;
}

async function readAdmin():Promise<AdminState> {
  if(!supabase)throw new Error('Supabase indisponível.');
  const {data,error}=await supabase.rpc('distrihub_ai_admin');
  if(error||!data)throw new Error('Não foi possível carregar os controles. Confira o acesso de Super Admin.');
  return data as AdminState;
}
