import { businessTimeZone } from '../../lib/adminDashboard';
import { useEffect, useMemo, useState } from 'react';
import { cashBusinessDay, cashDaySalesTotal, cashTotals, type CashMovement, type CashSession } from '../../lib/cashRegister';
import { money } from '../../utils';

import { useCashHistoryPage, type CashHistorySummary, type ReadCashHistory } from '../../hooks/useCashHistoryPage';

type Props = {
  timeZone?: string;
  branchId: string;
  branchName: string;
  sessions: CashSession[];
  movements: CashMovement[];
  history?: CashHistorySummary | null;
  readHistory?: ReadCashHistory;
  isActive?: boolean;
  onViewReport: (sessionId: string, session: CashSession) => void;
};

export function CashOverview({ timeZone, branchId, branchName, sessions, movements, history = null, readHistory, isActive = true, onViewReport }: Props) {
  const [status, setStatus] = useState('abertos');
  const [operator, setOperator] = useState('');
  const [page, setPage] = useState(0);
  const serverPaging = Boolean(history && status !== 'abertos');
  const remote = useCashHistoryPage(serverPaging && isActive ? readHistory : undefined,
    status === 'todos' ? 'todos' : 'fechados', operator && operator !== 'todos' ? operator : null, page, history);
  const remoteSessions = remote.data?.sessions;
  const rows = useMemo(() => {
    const grouped = new Map<string, CashMovement[]>();
    for (const movement of movements) {
      const group = grouped.get(movement.session_id) ?? [];
      group.push(movement); grouped.set(movement.session_id, group);
    }
    const displayedSessions = serverPaging ? remoteSessions ?? [] : sessions;
    return displayedSessions.filter(session => session.branch_id === branchId).map(session => {
      const totals = session.closed_at && session.closing_totals ? session.closing_totals : cashTotals(grouped.get(session.id) ?? []);
      const expected = session.closed_at && session.expected_amount != null
        ? Number(session.expected_amount) : (Math.round(Number(session.opening_amount) * 100) + Math.round(Number(totals.dinheiro ?? 0) * 100)) / 100;
      return { session, totals, expected };
    }).sort((a, b) => b.session.opened_at.localeCompare(a.session.opened_at) || b.session.id.localeCompare(a.session.id));
  }, [branchId, movements, remoteSessions, serverPaging, sessions]);
  const operators = new Map<string, string>(Object.entries(history?.operators ?? {}));
  for (const { session } of rows) {
    if (!operators.has(session.actor_key)) operators.set(session.actor_key, session.operator_name);
  }
  const showTotals = operator === 'todos';
  const open = showTotals ? sessions.filter(session => session.branch_id === branchId && !session.closed_at) : [];
  const openBalance = open.reduce((sum, session) =>
    sum + Math.round(Number(session.opening_amount) * 100) +
    Math.round((cashTotals(movements.filter(movement => movement.session_id === session.id)).dinheiro ?? 0) * 100), 0) / 100;
  const dailySales = showTotals
    ? history ? Object.values(history.day_totals).reduce((sum, amount) => sum + Math.round(Number(amount) * 100), 0) / 100
      : cashDaySalesTotal(movements, sessions, branchId, null, cashBusinessDay(new Date(), timeZone), timeZone)
    : 0;
  const filtered = rows.filter(({ session }) =>
    (status === 'todos' || (status === 'abertos' ? !session.closed_at : Boolean(session.closed_at))) &&
    (!operator || showTotals || session.actor_key === operator));
  const pages = Math.max(1, Math.ceil((serverPaging ? remote.data?.total ?? 0 : filtered.length) / 25));
  const currentPage = serverPaging ? page : Math.min(page, pages - 1);
  const visibleRows = serverPaging ? rows : filtered.slice(currentPage * 25, (currentPage + 1) * 25);
  useEffect(() => {
    if (serverPaging && remote.data && page >= pages) setPage(pages - 1);
  }, [serverPaging, remote.data, page, pages]);
  if (rows.some(row => row.session.history_complete === false) || open.some(session => session.history_complete === false)) return <section className="cash-card"><p role="alert">O resumo dos caixas está incompleto. Atualize os dados antes de conferir os saldos.</p></section>;
  return <section className="cash-card cash-overview" aria-label="Visão geral dos caixas">
    <h4>Visão geral dos caixas · {branchName}</h4>
    <p>Selecione um operador para conferir seus caixas ou Todos os operadores para ver o total da filial.</p>
    <div className="cash-fields">
      <label>Operador<select aria-label="Operador dos caixas" value={operator} onChange={event => { setOperator(event.target.value); setPage(0); }}>
        <option value="">Selecione uma visão</option>
        <option value="todos">Todos os operadores</option>
        {[...operators].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')).map(([actor, name]) => (
          <option key={actor} value={actor}>{name}</option>
        ))}
      </select></label>
      <label>Situação<select aria-label="Situação dos caixas" value={status} onChange={event => { setStatus(event.target.value); setPage(0); }}><option value="abertos">Abertos</option><option value="fechados">Fechados</option><option value="todos">Todos</option></select></label>
    </div>
    {showTotals && <div className="cash-summary">
      <div><small>Caixas abertos</small><strong>{open.length}</strong></div>
      <div><small>Dinheiro esperado nos caixas abertos</small><strong>{money.format(openBalance)}</strong></div>
      <div><small>Total de vendas de hoje em todos os caixas</small><strong>{money.format(dailySales)}</strong></div>
      <div><small>Caixas fechados no histórico</small><strong>{history?.closed_count ?? rows.length - open.length}</strong></div>
    </div>}
    <div className="stock-table-wrap cash-overview-wrap"><table className="rma-table cash-overview-table"><thead><tr><th>Operador</th><th>Abertura</th><th>Situação</th><th>Dinheiro esperado</th><th>PIX líquido</th><th>Cartões líquidos</th><th>Faturado a receber</th><th>Diferença no fechamento</th><th>Relatório</th></tr></thead><tbody>
      {visibleRows.map(({ session, totals, expected }) => <tr key={session.id}>
        <td data-label="Operador" className="cash-overview-operator">{session.operator_name}</td><td data-label="Abertura">{new Date(session.opened_at).toLocaleString('pt-BR', timeZone ? { timeZone: businessTimeZone(timeZone) } : undefined)}</td><td data-label="Situação">{session.closed_at ? 'Fechado' : 'Aberto'}</td>
        <td data-label="Dinheiro esperado">{money.format(expected)}</td><td data-label="PIX líquido">{money.format(totals.pix ?? 0)}</td><td data-label="Cartões líquidos">
          {totals.cartao_credito !== undefined && <div>Crédito: {money.format(totals.cartao_credito)}</div>}
          {totals.cartao_debito !== undefined && <div>Débito: {money.format(totals.cartao_debito)}</div>}
          {(totals.cartao || (totals.cartao_credito === undefined && totals.cartao_debito === undefined)) ? <div>{money.format(totals.cartao ?? 0)}</div> : null}
        </td><td data-label="Faturado a receber">{money.format(totals.faturado ?? 0)}</td>
        <td data-label="Diferença no fechamento">{session.closed_at && session.difference != null ? money.format(Number(session.difference)) : '—'}</td>
        <td data-label="Relatório" className="cash-overview-actions"><button type="button" className="rma-advance-btn" onClick={() => onViewReport(session.id, session)}>Ver relatório</button></td>
      </tr>)}
      {serverPaging && !remote.data
        ? <tr><td colSpan={9} className="empty-row">{remote.error ? <>Não foi possível carregar o histórico. <button type="button" onClick={remote.retry}>Tentar novamente</button></> : 'Carregando histórico…'}</td></tr>
        : !visibleRows.length && <tr><td colSpan={9} className="empty-row">Nenhum caixa encontrado para estes filtros.</td></tr>}
    </tbody></table></div>
    <p>Dinheiro esperado inclui troco inicial, vendas em dinheiro, suprimentos, sangrias e devoluções. PIX, cartão e faturado não compõem o dinheiro físico.</p>
    {pages > 1 && <div className="cash-fields"><button type="button" className="rma-advance-btn" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Página anterior</button><span>Página {currentPage + 1} de {pages}</span><button type="button" className="rma-advance-btn" disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>Próxima página</button></div>}
  </section>;
}
