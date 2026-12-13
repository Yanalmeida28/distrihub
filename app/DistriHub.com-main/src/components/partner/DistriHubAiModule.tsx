import { useEffect, useRef, useState } from 'react';
import { Wand2, MessageCircle, FileText, Settings, BarChart3, History, Layers, Package } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { money } from '../../utils';

const sections = [
  { id: 'assistant', label: 'Assistente IA', icon: Wand2 },
  { id: 'bot', label: 'Robô de atendimento', icon: MessageCircle },
  { id: 'quotes', label: 'Orçamentos', icon: FileText },
  { id: 'integrations', label: 'Integrações', icon: Package },
  { id: 'automation', label: 'Automações', icon: Layers },
  { id: 'analytics', label: 'Análises', icon: BarChart3 },
  { id: 'history', label: 'Histórico', icon: History },
  { id: 'settings', label: 'Configurações', icon: Settings },
] as const;
const operations = {stock_read:'Consulta de estoque',price_read:'Consulta de preços',quote_draft:'Rascunho de orçamento',assistant:'Assistente OpenAI'};
const states = {reserved:'Em andamento',completed:'Concluída',failed:'Recusada',uncertain:'Pendente de reconciliação'};
type Product = {id:string; name:string; sku:string|null; stock:number|null; stockControlled:boolean; retailPrice:number; wholesalePrice:number|null};
type Quote = {items:{productId:string;name:string;quantity:number;unitPriceCents:number;totalCents:number;availabilityVerified:boolean}[];totalCents:number};
type Entry = {request_id:string;capability:keyof typeof operations;state:keyof typeof states;result_count:number|null;created_at:string};
type Status = {enabled:boolean; requestLimit:number; budgetMicrousd:number};
type Choice = {product:Product;quantity:string};
const clientError = (cause:unknown) => cause && typeof cause==='object' && 'message' in cause ? String(cause.message) : 'Não foi possível concluir a consulta.';

export function DistriHubAiModule({ branchId }: { branchId:string }) {
  const [selected,setSelected]=useState<(typeof sections)[number]['id']>('assistant');
  const [ownerToken,setOwnerToken]=useState('');
  const [password,setPassword]=useState('');
  const [status,setStatus]=useState<Status|null>(null);
  const [query,setQuery]=useState('');
  const [mode,setMode]=useState<'stock_read'|'price_read'>('stock_read');
  const [results,setResults]=useState<{products:Product[];truncated:boolean}|null>(null);
  const [choices,setChoices]=useState<Choice[]>([]);
  const [quote,setQuote]=useState<Quote|null>(null);
  const [entries,setEntries]=useState<Entry[]>([]);
  const [next,setNext]=useState<string|null>(null);
  const [monthRequests,setMonthRequests]=useState<number|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  useEffect(()=>{
    if (!ownerToken) return;
    const timer=window.setTimeout(()=>{
      setOwnerToken('');setStatus(null);setResults(null);setChoices([]);setQuote(null);
      setEntries([]);setNext(null);setMonthRequests(null);
    },15*60_000);
    return ()=>window.clearTimeout(timer);
  },[ownerToken]);

  async function run(work:()=>Promise<void>) {
    if (lock.current) return;
    lock.current=true;setBusy(true);setError('');
    try { await work(); }
    catch(cause) {
      const message=clientError(cause);
      if (message==='AI_OWNER_REQUIRED' || message==='Confirme a senha da Área do proprietário novamente.') {
        setOwnerToken('');setStatus(null);setResults(null);setChoices([]);setQuote(null);setEntries([]);setNext(null);setMonthRequests(null);
        setError('Confirme a senha da Área do proprietário novamente.');
      } else if (message==='AI_BRANCH_UNAVAILABLE') setError('Selecione uma filial ativa da sua empresa.');
      else setError(message);
    } finally { lock.current=false;setBusy(false); }
  }
  async function unlock() {
    if(!supabase || !branchId) throw new Error('Selecione uma filial ativa para continuar.');
    const value=password;setPassword('');
    const {data:token,error:failure}=await supabase.rpc('distrihub_ai_unlock',{p_branch_id:branchId,p_password:value});
    if(failure) throw failure;
    if(!token) throw new Error('Senha incorreta ou acesso temporariamente bloqueado por tentativas.');
    const {data,error:contextError}=await supabase.rpc('distrihub_ai_context',{p_branch_id:branchId,p_token:token,p_capability:'settings'});
    if(contextError) throw contextError;
    setStatus(data as Status);setOwnerToken(token);
  }
  async function request<T>(body:Record<string,unknown>):Promise<T> {
    if(!supabase || !ownerToken) throw new Error('AI_OWNER_REQUIRED');
    const {data,error:failure}=await supabase.functions.invoke<T>('distrihub-ai',{body:{...body,branchId,ownerToken}});
    if(failure) {
      const details=failure.context instanceof Response ? await failure.context.json().catch(()=>null) : null;
      throw new Error(details?.code==='AI_OWNER_REQUIRED' ? details.code : details?.error ?? 'Não foi possível consultar o DistriHub IA.');
    }
    if(!data) throw new Error('O servidor retornou uma resposta vazia.');
    return data;
  }
  async function search() {
    setResults(null);
    setResults(await request<{products:Product[];truncated:boolean}>({action:mode,query}));
  }
  function choose(product:Product) {
    setQuote(null);
    setChoices(current=>current.some(item=>item.product.id===product.id)||current.length>=50?current:[...current,{product,quantity:'1'}]);
  }
  async function prepareQuote() {
    setQuote(null);
    setQuote(await request<Quote>({action:'quote_draft',items:choices.map(({product,quantity})=>({productId:product.id,quantity:Number(quantity)}))}));
  }
  async function loadHistory(before:string|null=null) {
    if(!supabase || !ownerToken) throw new Error('AI_OWNER_REQUIRED');
    const {data,error:failure}=await supabase.rpc('distrihub_ai_history',{p_branch_id:branchId,p_token:ownerToken,p_before:before});
    if(failure) throw failure;
    const page=(data.entries as Entry[]).slice(0,20);
    setEntries(current=>before?[...current,...page]:page);
    setNext(data.entries.length>20?page[page.length-1].request_id:null);
    setMonthRequests(data.monthRequests);
  }

  return <section className="module-card distrihub-ai" aria-label="DistriHub IA">
    <style>{`
      .distrihub-ai .ai-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin:16px 0; }
      .distrihub-ai .ai-tile { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; min-height:84px; padding:10px; border:1px solid var(--dh-border); border-radius:12px; background:var(--dh-surface); color:inherit; font:inherit; cursor:pointer; overflow-wrap:anywhere; }
      .distrihub-ai .ai-tile[aria-pressed="true"] { outline:2px solid var(--dh-blue); outline-offset:-2px; }
      .distrihub-ai :is(button,input,select):focus-visible { outline:2px solid var(--dh-blue); outline-offset:2px; }
      .distrihub-ai .ai-form,.distrihub-ai .ai-results { display:grid; gap:12px; min-width:0; }
      .distrihub-ai .ai-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; padding-block:10px; border-bottom:1px solid var(--dh-border); overflow-wrap:anywhere; }
      .distrihub-ai .ai-row p { margin:4px 0; }
      .distrihub-ai .ai-row input { max-width:7rem; }
      @media(max-width:767px) { .distrihub-ai .ai-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    `}</style>
    <h2>DistriHub IA</h2>
    {!branchId && <p role="status">Selecione uma filial para acessar a central.</p>}
    {branchId && !ownerToken && <form className="ai-form" onSubmit={event=>{event.preventDefault();void run(unlock);}}>
      <label className="personalization-text-field">Senha da Área do proprietário
        <input type="password" autoComplete="current-password" required value={password} onChange={event=>setPassword(event.target.value)} disabled={busy}/>
      </label>
      <button type="submit" className="module-submit-btn" disabled={busy||!password}>{busy?'Conferindo…':'Confirmar acesso'}</button>
    </form>}
    {error && <p role="alert" className="otp-error-msg">{error}</p>}
    {ownerToken && <>
      <p role="status">{status?.enabled ? 'Consultas do ERP disponíveis. OpenAI, WhatsApp e Telegram estão desativados.' : 'O Super Admin precisa habilitar as consultas para esta empresa.'}</p>
      <nav className="ai-grid" aria-label="Recursos do DistriHub IA">
        {sections.map(({id,label,icon:Icon})=><button type="button" key={id} className="ai-tile" aria-pressed={selected===id} disabled={busy} onClick={()=>{setSelected(id);setError('');}}><Icon size={22} aria-hidden="true"/>{label}</button>)}
      </nav>
      <section className="module-card" aria-label={sections.find(item=>item.id===selected)?.label}>
        {selected==='assistant' && <>
          <h3>Estoque e preços</h3>
          <form className="ai-form" onSubmit={event=>{event.preventDefault();void run(search);}}>
            <label className="personalization-text-field">Tipo de consulta
              <select value={mode} disabled={busy} onChange={event=>{setMode(event.target.value as typeof mode);setResults(null);}}>
                <option value="stock_read">Estoque e disponibilidade</option><option value="price_read">Preços de varejo e atacado</option>
              </select>
            </label>
            <label className="personalization-text-field">Nome do produto
              <input value={query} maxLength={100} disabled={busy} onChange={event=>setQuery(event.target.value)} required/>
            </label>
            <button type="submit" className="module-submit-btn" disabled={busy||!status?.enabled||query.trim().length<2}>{busy?'Consultando…':'Consultar filial'}</button>
          </form>
          {results && <div className="ai-results" aria-live="polite">
            {!results.products.length && <p>Nenhum produto encontrado.</p>}
            {results.truncated && <p>Mostrando os primeiros 20 produtos. Refine a busca para localizar outros.</p>}
            {results.products.map(product=><article key={product.id} className="ai-row">
              <div><strong>{product.name}</strong>{product.sku&&<p>SKU {product.sku}</p>}
                {mode==='stock_read'?<p>{product.stockControlled?`${product.stock} un. disponíveis`:'Estoque sem controle'}</p>:<p>Varejo {money.format(product.retailPrice)} · Atacado {product.wholesalePrice===null?'Indisponível':money.format(product.wholesalePrice)}</p>}
              </div>
              <button type="button" className="rma-advance-btn" disabled={choices.length>=50||choices.some(item=>item.product.id===product.id)} onClick={()=>choose(product)}>Adicionar ao orçamento</button>
            </article>)}
          </div>}
        </>}
        {selected==='quotes' && <>
          <h3>Rascunho de orçamento</h3>
          <p>Adicione produtos pela consulta. O preço de varejo e o saldo são conferidos ao gerar o rascunho.</p>
          {!choices.length && <p>Nenhum produto adicionado.</p>}
          <form className="ai-form" onSubmit={event=>{event.preventDefault();void run(prepareQuote);}}>
            {choices.map(({product,quantity})=><div className="ai-row" key={product.id}>
              <strong>{product.name}</strong>
              <label>Quantidade <input aria-label={`Quantidade de ${product.name}`} type="number" min={1} max={10000} step={1} required value={quantity} disabled={busy}
                onChange={event=>{const value=event.target.value;setQuote(null);setChoices(current=>current.map(item=>item.product.id===product.id?{...item,quantity:value}:item));}}/></label>
              <button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>{setChoices(current=>current.filter(item=>item.product.id!==product.id));setQuote(null);}}>Remover</button>
            </div>)}
            <button type="submit" className="module-submit-btn" disabled={busy||!status?.enabled||!choices.length}>Gerar rascunho</button>
          </form>
          {quote && <div aria-live="polite">
            {quote.items.map(item=><p key={item.productId}>{item.name} · {item.quantity} × {money.format(item.unitPriceCents/100)} · {money.format(item.totalCents/100)}{!item.availabilityVerified?' · Confirme a disponibilidade':''}</p>)}
            <strong>Total {money.format(quote.totalCents/100)}</strong><p>Revise antes de compartilhar. Nenhuma venda ou reserva foi criada.</p>
          </div>}
        </>}
        {selected==='history' && <>
          <h3>Histórico da filial</h3>
          <button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>void run(()=>loadHistory())}>Atualizar histórico</button>
          {monthRequests!==null && !entries.length && <p>Nenhuma operação nesta filial.</p>}
          {entries.map(entry=><div className="ai-row" key={entry.request_id}><strong>{operations[entry.capability]}</strong><span>{states[entry.state]}{entry.result_count===null?'':` · ${entry.result_count} itens`}</span><time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString('pt-BR')}</time></div>)}
          {next && <button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>void run(()=>loadHistory(next))}>Carregar anteriores</button>}
        </>}
        {selected==='analytics' && <><h3>Uso da filial neste mês</h3><button type="button" className="rma-advance-btn" disabled={busy} onClick={()=>void run(()=>loadHistory())}>Consultar uso</button>{monthRequests!==null&&<p>{monthRequests} operações registradas nesta filial.</p>}</>}
        {selected==='integrations' && <><h3>Integrações</h3><p>ERP: estoque, preços e orçamentos. OpenAI, WhatsApp e Telegram: desativados.</p></>}
        {selected==='bot' && <><h3>Robô de atendimento</h3><p>Atendimento automático desativado. WhatsApp e Telegram estão desconectados.</p></>}
        {selected==='automation' && <><h3>Automações</h3><p>Nenhuma automação externa ativa. Orçamentos exigem revisão humana.</p></>}
        {selected==='settings' && <><h3>Limites da empresa</h3><p>{status?.requestLimit??0} consultas por mês, compartilhadas entre as filiais.</p><p>OpenAI desativada. A chave será configurada no servidor.</p></>}
      </section>
    </>}
  </section>;
}
