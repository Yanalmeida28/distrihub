import { useState } from 'react';
import { Wand2, MessageCircle, FileText, Settings, BarChart3, History, Layers, Package } from 'lucide-react';

const sections = [
  { id: 'assistant', label: 'Assistente IA', icon: Wand2, description: 'Consultas de estoque, preços e indicadores.' },
  { id: 'bot', label: 'Robô de atendimento', icon: MessageCircle, description: 'Atendimento comercial e transferência para vendedor.' },
  { id: 'quotes', label: 'Orçamentos', icon: FileText, description: 'Preparação de orçamentos com aprovação humana.' },
  { id: 'integrations', label: 'Integrações', icon: Package, description: 'Conexões com ERP, catálogo e canais externos.' },
  { id: 'automation', label: 'Automações', icon: Layers, description: 'Rotinas autorizadas e acompanhamento comercial.' },
  { id: 'analytics', label: 'Análises inteligentes', icon: BarChart3, description: 'Indicadores de estoque, vendas e gestão.' },
  { id: 'history', label: 'Histórico', icon: History, description: 'Auditoria de consultas e ações.' },
  { id: 'settings', label: 'Configurações', icon: Settings, description: 'Fornecedor OpenAI, permissões e limites de consumo.' },
] as const;

export function DistriHubAiModule() {
  const [selected, setSelected] = useState<(typeof sections)[number]['id']>('assistant');
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<{question:string; answer:string}[]>([]);
  function simulate() {
    const value = question.trim();
    if (!value || value.length > 2000) return;
    const answer = /estoque|produto|preço|preco/i.test(value)
      ? 'Simulação: a consulta real dependerá da autorização do servidor e da filial selecionada. Nenhum estoque foi consultado.'
      : /orçamento|orcamento/i.test(value)
      ? 'Simulação: o orçamento será calculado pelo ERP e exigirá aprovação. Nenhuma venda foi registrada.'
      : 'Simulação: solicitação recebida. O serviço OpenAI ainda não está conectado.';
    setHistory(previous => [...previous.slice(-19), {question:value,answer}]);
    setQuestion('');
  }
  const section = sections.find(item => item.id === selected) ?? sections[0];
  return <section className="module-card distrihub-ai" aria-label="DistriHub IA">
    <style>{`
      .distrihub-ai .ai-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin:16px 0; }
      .distrihub-ai .ai-tile { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; min-height:90px; padding:12px; border:1px solid currentColor; border-radius:12px; background:transparent; color:inherit; font:inherit; cursor:pointer; overflow-wrap:anywhere; }
      .distrihub-ai .ai-tile[aria-pressed="true"] { outline:2px solid currentColor; outline-offset:-4px; }
      .distrihub-ai .ai-tile:focus-visible { outline:3px solid currentColor; }
      @media(max-width:767px){ .distrihub-ai .ai-grid {grid-template-columns:repeat(2,minmax(0,1fr));} }
    `}</style>
    <h2>DistriHub IA</h2>
    <p>Central de inteligência e automação empresarial</p>
    <p role="status">Modo demonstração local — respostas simuladas. Nenhum dado é enviado à OpenAI.</p>
    <nav className="ai-grid" aria-label="Recursos de inteligência artificial">
      {sections.map(({id,label,icon:Icon}) => <button type="button" key={id} className="ai-tile" aria-pressed={selected===id} onClick={()=>setSelected(id)}><Icon size={24} aria-hidden="true"/><span>{label}</span></button>)}
    </nav>
    <section className="module-card" aria-label={section.label}>
      <h3>{section.label}</h3><p>{section.description}</p>
      {selected==='integrations' && <p>Estoque, PDV, financeiro, CRM, ordens de serviço, catálogo, WhatsApp e Telegram: integração pendente.</p>}
      {selected==='settings' && <p>Fornecedor previsto: OpenAI. A chave será configurada exclusivamente no servidor.</p>}
      {selected==='history' && <><p>Histórico local de demonstração (não persistido).</p>{history.map((entry,index)=><article key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></article>)}<button type="button" onClick={()=>setHistory([])}>Limpar histórico</button></>}
      {selected==='assistant' ? <form onSubmit={event=>{event.preventDefault();simulate();}}>
        <label htmlFor="ai-demo-question">Pergunta de demonstração (não informe dados pessoais)</label>
        <textarea id="ai-demo-question" value={question} maxLength={2000} onChange={event=>setQuestion(event.target.value)} rows={3} style={{display:'block',width:'100%',marginBlock:12}}/>
        <button type="submit" className="module-submit-btn" disabled={!question.trim()}>Simular consulta</button>
        <div aria-live="polite">{history.slice(-5).map((entry,index)=><article key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></article>)}</div>
      </form> : selected!=='history' && <p>Recurso indisponível até a configuração e validação do serviço seguro de IA.</p>}
    </section>
  </section>;
}
