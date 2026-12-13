import { useState } from 'react';
import type { AdminLojista } from '../types';

export function AdminAiModule({ companies }: { companies: AdminLojista[] }) {
  const [search, setSearch] = useState('');
  const filtered = companies.filter(company => (company.business_name ?? '').toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
  return <section className="module-card admin-ai" aria-label="Gerenciamento DistriHub IA">
    <h2>DistriHub IA</h2>
    <p role="status">Configuração em desenvolvimento. Nenhuma integração ativa nesta versão.</p>
    <section className="module-card">
      <h3>Fornecedor de inteligência</h3>
      <p>OpenAI — API não configurada</p>
      <p>A chave será armazenada no servidor. Não informe credenciais neste painel.</p>
    </section>
    <section className="module-card">
      <h3>Consumo e limites</h3>
      <p>Monitoramento indisponível até a integração do serviço de IA.</p>
      <p>Limites por empresa, orçamento global e auditoria: pendentes de implementação no servidor.</p>
    </section>
    <section className="module-card">
      <h3>Empresas ({filtered.length})</h3>
      <label htmlFor="admin-ai-search">Buscar empresa</label>
      <input id="admin-ai-search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Nome da empresa" />
      {filtered.length===0 && <p>Nenhuma empresa encontrada.</p>}
      <div style={{display:'grid',gap:8,marginTop:12}}>
        {filtered.map(company=><div key={company.user_id} className="module-card">
          <strong>{company.business_name}</strong>
          <p>Plano: {company.subscription_plan ?? 'Não informado'}</p>
          <p>Ativação de IA: indisponível até configuração do servidor.</p>
          <button type="button" className="module-submit-btn" disabled>Configurar acesso</button>
        </div>)}
      </div>
    </section>
  </section>;
}
