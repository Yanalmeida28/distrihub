import { businessTimeZone, getAdminPeriodRange } from '../../lib/adminDashboard';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Wallet, Printer, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { isDefinitiveSaleRejection, pdvErrorMessage } from '../../lib/pdv';
import { CashRequestStore, cashAmount, cashBusinessDay, cashDaySalesTotal, cashPaymentLabels, cashTotals, printCashReport, type CashMovement, type CashRequest, type CashSession } from '../../lib/cashRegister';
import { money } from '../../utils';
import { CashOverview } from './CashOverview';
import { useCashHistoryPage, type CashHistorySummary, type ReadCashHistory } from '../../hooks/useCashHistoryPage';
import { PartnerReadFlight } from '../../lib/partnerSync';
import type { PartnerSale, PartnerSalesperson } from '../../types';

type Props = {
  timeZone?: string;
  branchId: string;
  branchName: string;
  scopeKey: string;
  sales: PartnerSale[];
  operatorId: string | null;
  operatorPin: string | null;
  salespeople: PartnerSalesperson[];
  isActive?: boolean;
  managedSessionId?: string | null;
  onManageSession?: (session: CashSession | null) => void;
  onGoToPdv?: () => void;
};

type CashDetail = { session: CashSession; movements: CashMovement[]; sales: PartnerSale[] };
type RefundData = Pick<CashDetail, 'movements' | 'sales'> & { sessions: CashSession[] };

export function CashRegisterModule({ timeZone, branchId, branchName, scopeKey, sales, operatorId, operatorPin, salespeople, isActive = true, managedSessionId = null, onManageSession, onGoToPdv }: Props) {
  const [sessions, setSessions] = useState<CashSession[]>([]);
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [expandedSale, setExpandedSale] = useState<{ sessionId: string; saleId: string } | null>(null);
  const [opening, setOpening] = useState('0');
  const [amount, setAmount] = useState('');
  const [kind, setKind] = useState<'sangria' | 'suprimento'>('sangria');
  const [reason, setReason] = useState('');
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [refundSaleId, setRefundSaleId] = useState('');
  const [refundMethod, setRefundMethod] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [supervisorPin, setSupervisorPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<CashRequest | null>(null);
  const [actorKey, setActorKey] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [sharedCheckout, setSharedCheckout] = useState(false);
  const [canViewOverview, setCanViewOverview] = useState(false);
  const [cashSales, setCashSales] = useState<PartnerSale[]>([]);
  const [history, setHistory] = useState<CashHistorySummary | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [closedPage, setClosedPage] = useState(0);
  const [historySelection, setHistorySelection] = useState<CashSession | null>(null);
  const [refundData, setRefundData] = useState<RefundData | null>(null);
  const [refundReading, setRefundReading] = useState(false);
  const [refundReadError, setRefundReadError] = useState('');
  const refundReadId = useRef(0);
  const [loadReportItems, setLoadReportItems] = useState(false);
  const [reportItems, setReportItems] = useState<{ key: string; movements: CashMovement[]; rows: Map<string, PartnerSale['items']>; detail?: CashDetail } | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportRetry, setReportRetry] = useState(0);
  const inFlight = useRef(false);
  const reportRef = useRef<HTMLElement | null>(null);
  const generation = useRef(0);
  const reads = useRef(new PartnerReadFlight());
  const hasSnapshot = useRef(false);
  const context = useRef({ branchId, operatorId, operatorPin, scopeKey });
  context.current = { branchId, operatorId, operatorPin, scopeKey };
  const invalidateReads = useCallback(() => { generation.current++; }, []);

  const refresh = useCallback(async (reusePending = false) => {
    if (!supabase) throw new Error('Conecte-se para usar o controle de caixa.');
    const request = ++generation.current;
    const now = new Date();
    const { data, error, hasSeparateItems } = await reads.current.run(JSON.stringify([scopeKey, branchId, operatorId, operatorPin]), async signal => {
      const args = { p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin };
      const rpc = (name: string, params: Record<string, unknown> = args) => {
        const query = supabase!.rpc(name, params);
        return typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
      };
      const { start, end } = getAdminPeriodRange('hoje', undefined, undefined, now, timeZone);
      let summary = await rpc('read_partner_cash_summary', { ...args, p_day_start: start.toISOString(), p_day_end: end.toISOString() });
      if (summary.error?.code === 'PGRST202' || summary.error?.code === '42883') {
        summary = await rpc('read_partner_cash_summary');
      }
      if (summary.error?.code === 'PGRST202' || summary.error?.code === '42883') {
        return { ...await rpc('read_partner_cash_register'), hasSeparateItems: false };
      }
      return { ...summary, hasSeparateItems: summary.data?.items_separate === true };
    }, reusePending);
    if (error) throw error;
    if (!data || typeof data.actor_key !== 'string' || !Array.isArray(data.sessions) || !Array.isArray(data.movements)) throw new Error('Não foi possível conferir os dados do Caixa. Atualize antes de operar.');
    if (data.history_paged === true && (!data.day_totals || !data.operators || !Number.isSafeInteger(data.closed_count))) {
      throw new Error('Não foi possível confirmar os totais do Caixa.');
    }
    if (request === generation.current) {
      hasSnapshot.current = true;
      setSessions(data.sessions ?? []);
      setMovements(data.movements ?? []);
      setActorKey(data.actor_key);
      setCanManage(data.can_manage === true);
      setSharedCheckout(data.operator_only === false);
      setCanViewOverview(data.can_view_overview === true);
      setCashSales(data.sales ?? []);
      setLoadReportItems(hasSeparateItems);
      setHistory(data.history_paged === true ? {
        day: cashBusinessDay(now, timeZone), day_totals: data.day_totals, closed_count: data.closed_count, operators: data.operators,
      } : null);
    }
  }, [branchId, operatorId, operatorPin, scopeKey, timeZone]);

  useEffect(() => {
    hasSnapshot.current = false;
    setLoading(true); setError(null); setNotice(null); setSessions([]); setMovements([]);
    setActorKey(''); setCanManage(false); setSharedCheckout(false); setCanViewOverview(false); setCashSales([]); setLoadReportItems(false); setReportItems(null); setReportError(null);
    setHistory(null); setShowClosed(false); setClosedPage(0); setHistorySelection(null);
    refundReadId.current++; setRefundData(null); setRefundReading(false); setRefundReadError('');
    setSelectedId(''); setExpandedSale(null); setSupervisorId(''); setSupervisorPin(''); setCounted(''); setNotes('');
    setOpening('0'); setAmount(''); setKind('sangria'); setReason(''); setSupervisorId('');
    setRefundSaleId(''); setRefundMethod(''); setRefundAmount(''); setRefundReason('');
    setPending(null);
    try { setPending(new CashRequestStore(sessionStorage, scopeKey).read()); }
    catch (e) { setError(pdvErrorMessage(e)); setLoading(false); return; }
    return invalidateReads;
  }, [branchId, operatorId, operatorPin, scopeKey, invalidateReads]);

  const salesRevision = useMemo(() => {
    if (!isActive) return '';
    const branchSales = sales.filter(sale => sale.branch_id === branchId || !sale.branch_id);
    branchSales.sort((first, second) => first.id.localeCompare(second.id));
    return JSON.stringify(branchSales.map(sale => [sale.id, sale.status, sale.payment_status, sale.total,
      sale.cash_session_id, sale.payment_method, sale.payment_splits?.map(({ method, amount }) => [method, amount]),
      sale.freight_fee, sale.updated_at]));
  }, [sales, branchId, isActive]);

  useEffect(() => {
    if (!isActive || !branchId) { invalidateReads(); setLoading(false); return; }
    let active = true;
    const sync = (reusePending = true) => {
      setLoading(true);
      void refresh(reusePending).then(() => { if (active) setError(null); })
        .catch(e => { if (active) setError(pdvErrorMessage(e)); })
        .finally(() => { if (active) setLoading(false); });
    };
    const visible = () => { if (document.visibilityState === 'visible') sync(); };
    const focused = () => sync();
    const changed = () => sync(false);
    sync(false);
    window.addEventListener('focus', focused);
    window.addEventListener('distrihub:cash-changed', changed);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false; invalidateReads();
      window.removeEventListener('focus', focused); window.removeEventListener('distrihub:cash-changed', changed);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refresh, isActive, branchId, salesRevision, invalidateReads]);

  const readHistory = useCallback<ReadCashHistory>(async (status, actor, offset, signal) => {
    if (!supabase) throw Error('Serviço de caixa indisponível.');
    const query = supabase.rpc('read_partner_cash_history_page', {
      p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin,
      p_status: status, p_actor: actor, p_offset: offset,
    });
    const { data, error } = await (typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query);
    if (error || !Array.isArray(data?.sessions) || !Number.isSafeInteger(data?.total)) throw Error('Histórico indisponível.');
    return data;
  }, [branchId, operatorId, operatorPin]);
  const closedHistory = useCashHistoryPage(history && showClosed && isActive ? readHistory : undefined,
    'fechados', null, closedPage, history);
  const closedSessions = closedHistory.data?.sessions ?? [];
  const closedPageCount = Math.max(1, Math.ceil((closedHistory.data?.total ?? 0) / 25));
  useEffect(() => {
    if (closedHistory.data && closedPage >= closedPageCount) setClosedPage(closedPageCount - 1);
  }, [closedHistory.data, closedPage, closedPageCount]);

  const ownCurrent = sessions.find(s => !s.closed_at && s.actor_key === actorKey);
  const current = managedSessionId
    ? canManage ? sessions.find(s => s.id === managedSessionId && !s.closed_at) : undefined
    : ownCurrent;
  const supervised = Boolean(current && current.actor_key !== actorKey);
  const otherOpenSessions = sessions.filter(s => !s.closed_at && s.actor_key !== actorKey);
  const selected = sessions.find(s => s.id === selectedId) ?? (history && historySelection?.id === selectedId ? historySelection : null)
    ?? current ?? sessions[0];
  const paged = history !== null;
  const reportSessionId = selected?.id;
  const reportKey = JSON.stringify([scopeKey, branchId, operatorId, reportSessionId]);
  const hasSaleMovements = movements.some(m => m.session_id === reportSessionId && m.kind === 'venda');
  const needsReportItems = Boolean(reportSessionId && (paged || (loadReportItems && hasSaleMovements)));
  const selectedReport = reportItems?.key === reportKey && reportItems.movements === movements ? reportItems : null;

  useEffect(() => {
    if (!isActive || !needsReportItems || !supabase) return;
    let active = true;
    const controller = new AbortController();
    setReportItems(null);
    setReportError(null);
    async function load() {
      try {
        const query = supabase!.rpc(paged ? 'read_partner_cash_history_report' : 'read_partner_cash_report_items', {
          p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin, p_cash_session_id: reportSessionId,
        });
        const { data, error } = await (typeof query.abortSignal === 'function' ? query.abortSignal(controller.signal) : query);
        if (error) throw error;
        if (paged) {
          if (data?.session?.id !== reportSessionId || data?.session?.branch_id !== branchId ||
            !Array.isArray(data?.movements) || !Array.isArray(data?.sales)) throw Error();
          if (active) setReportItems({ key: reportKey, movements, rows: new Map(), detail: data });
        } else {
          if (!Array.isArray(data)) throw Error();
          if (active) setReportItems({ key: reportKey, movements, rows: new Map(data.map(row => [row.id, row.items])) });
        }
      } catch {
        if (active) setReportError(paged ? 'Não foi possível carregar o relatório deste caixa.' : 'Não foi possível carregar os produtos deste caixa.');
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [isActive, needsReportItems, branchId, operatorId, operatorPin, reportSessionId, reportKey, movements, reportRetry, paged]);

  const reportSession = selectedReport?.detail?.session ?? selected;
  const selectedMovements = selectedReport?.detail?.movements ?? movements.filter(m => m.session_id === selected?.id);
  const totals = reportSession?.closing_totals ?? cashTotals(selectedMovements);
  const today = history?.day ?? cashBusinessDay(new Date(), timeZone);
  const dayTotal = history ? Number(history.day_totals[selected?.actor_key ?? actorKey] ?? 0)
    : cashDaySalesTotal(movements, sessions, branchId, selected?.actor_key ?? actorKey, today, timeZone);
  const expected = reportSession && reportSession.history_complete !== false ? Math.round((Number(reportSession.opening_amount) + (totals.dinheiro ?? 0)) * 100) / 100 : 0;
  const currentExpected = current ? Math.round((Number(current.opening_amount) +
    (cashTotals(movements.filter(movement => movement.session_id === current.id)).dinheiro ?? 0)) * 100) / 100 : 0;
  const normalizedCounted = counted.trim().replace(',', '.');
  const closingHasDifference = /^\d+(\.\d{1,2})?$/.test(normalizedCounted) && Number(normalizedCounted) !== currentExpected;
  const pendingMayNeedAuthorization = pending && (
    pending.action === 'devolver' ||
    (pending.action === 'movimentar' && pending.kind === 'sangria') ||
    (pending.action === 'fechar' && (pending.sessionId !== current?.id || pending.amount !== currentExpected))
  );
  const managers = salespeople.filter(p => p.is_active && ['administrador', 'gerente'].includes(p.role));
  const refundMovements = history ? refundData?.movements ?? [] : movements;
  const refundSessions = history ? refundData?.sessions ?? [] : sessions;
  const originalSaleMovements = refundMovements.filter(movement => movement.kind === 'venda');
  const eligiblePayments = (saleId: string) => originalSaleMovements.filter(original =>
    original.sale_id === saleId && ['dinheiro', 'pix', 'cartao', 'cartao_credito', 'cartao_debito'].includes(original.payment_method) &&
    refundSessions.some(session => session.id === original.session_id && session.closed_at));
  const paymentRemaining = (original: CashMovement) => Math.round((Number(original.amount) - refundMovements
    .filter(movement => movement.sale_id === original.sale_id && movement.payment_method === original.payment_method && ['devolucao', 'estorno'].includes(movement.kind))
    .reduce((sum, movement) => sum + Number(movement.amount), 0)) * 100) / 100;
  const allSales = [...cashSales, ...sales.filter(sale => !cashSales.some(saved => saved.id === sale.id))];
  const selectedSales = (selectedReport?.detail?.sales ?? allSales).flatMap(sale => {
    const movement = selectedMovements.find(movement => movement.sale_id === sale.id && movement.kind === 'venda');
    return movement && (!sale.branch_id || sale.branch_id === selected?.branch_id) ? [{ sale, movement }] : [];
  });

  const refundableSales = (history ? refundData?.sales ?? [] : allSales).filter(sale => sale.branch_id === branchId && sale.status === 'concluida' &&
    eligiblePayments(sale.id).some(original => paymentRemaining(original) > 0));
  const selectedRefundSale = refundableSales.find(sale => sale.id === refundSaleId);
  const refundPayments = selectedRefundSale ? eligiblePayments(selectedRefundSale.id).filter(original => paymentRemaining(original) > 0) : [];
  const refundOriginal = refundPayments.find(original => original.payment_method === refundMethod) ?? refundPayments[0];
  const refundRemaining = refundOriginal ? paymentRemaining(refundOriginal) : 0;

  async function loadRefundData() {
    if (!supabase || refundReading) return;
    const request = ++refundReadId.current;
    setRefundReading(true); setRefundReadError('');
    try {
      const { data, error } = await supabase.rpc('read_partner_cash_summary', {
        p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin,
      });
      if (error || !Array.isArray(data?.movements) || !Array.isArray(data?.sessions) || !Array.isArray(data?.sales)) throw Error();
      if (request === refundReadId.current) setRefundData(data);
    } catch {
      if (request === refundReadId.current) setRefundReadError('Não foi possível consultar as vendas para devolução.');
    } finally {
      if (request === refundReadId.current) setRefundReading(false);
    }
  }

  async function mutate(action: 'abrir' | 'movimentar' | 'fechar' | 'devolver', recovery = false) {
    if (!supabase || inFlight.current) return;
    const startedContext = context.current;
    const stillCurrent = () => context.current.scopeKey === startedContext.scopeKey && context.current.branchId === startedContext.branchId && context.current.operatorId === startedContext.operatorId && context.current.operatorPin === startedContext.operatorPin;
    inFlight.current = true; setBusy(true); setError(null); setNotice(null);
    try {
      const store = new CashRequestStore(sessionStorage, scopeKey);
      const previous = store.read();
      if (previous && !recovery) throw new Error('Confirme a operação pendente antes de registrar outra movimentação.');
      const request: CashRequest | null = recovery ? previous : {
        id: crypto.randomUUID(), action, sessionId: action === 'abrir' ? null : current?.id ?? null,
        saleId: action === 'devolver' ? refundSaleId : null,
        paymentMethod: action === 'devolver' ? refundOriginal?.payment_method ?? null : null,
        amount: cashAmount(action === 'abrir' ? opening : action === 'fechar' ? counted : action === 'devolver' ? refundAmount : amount),
        kind: action === 'devolver' ? 'dinheiro' : kind,
        reason: action === 'fechar' ? notes.trim() : action === 'devolver' ? refundReason.trim() : reason.trim(),
        supervised,
      };
      if (!request) throw new Error('Nenhuma operação pendente.');
      if (!recovery && (loading || !isActive || (action !== 'abrir' && !current))) throw new Error('Atualize e selecione um caixa aberto antes de operar.');
      if (request.action === 'movimentar' && (!request.reason || request.amount <= 0)) throw new Error('Informe um valor maior que zero e o motivo da movimentação.');
      if (request.action === 'devolver') {
        if (!request.saleId || !request.reason || request.amount <= 0) {
          throw new Error('A solicitação de devolução pendente está incompleta.');
        }
        if (!recovery && (!selectedRefundSale || !refundOriginal ||
          !['dinheiro', 'pix', 'cartao', 'cartao_credito', 'cartao_debito'].includes(refundOriginal.payment_method) ||
          request.amount > refundRemaining)) {
          throw new Error('Selecione uma venda elegível e informe um valor dentro do saldo disponível.');
        }
      }
      store.save(request); setPending(request);
      const { error } = request.action === 'devolver'
        ? await supabase.rpc(request.supervised ? 'supervised_record_partner_cash_refund' : 'record_partner_cash_refund', {
          p_branch_id: branchId,
          p_salesperson_id: operatorId,
          p_pin: operatorPin,
          p_session_id: request.sessionId,
          p_sale_id: request.saleId,
          p_refund_method: request.paymentMethod ?? null,
          p_amount: request.amount,
          p_reason: request.reason,
          p_supervisor_id: canManage ? null : supervisorId || null,
          p_supervisor_pin: canManage ? null : supervisorPin || null,
          p_request_id: request.id,
        })
        : await supabase.rpc(request.supervised ? 'supervised_mutate_partner_cash_register' : 'mutate_partner_cash_register', {
          p_action: request.action, p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin,
          p_session_id: request.sessionId,
          p_amount: request.amount, p_kind: request.kind, p_reason: request.reason,
          p_supervisor_id: canManage ? null : supervisorId || null, p_supervisor_pin: canManage ? null : supervisorPin || null,
          p_request_id: request.id,
        });
      if (error) {
        if (!previous && isDefinitiveSaleRejection(error.code ?? '')) {
          store.clear(); if (stillCurrent()) setPending(null);
          throw error;
        }
        if (previous && isDefinitiveSaleRejection(error.code ?? '')) {
          const resolution = await supabase.rpc('resolve_partner_cash_request', {
            p_branch_id: branchId, p_salesperson_id: operatorId, p_pin: operatorPin, p_request: request,
          });
          if (resolution.error) throw resolution.error;
          if (resolution.data === false) {
            store.clear(); if (stillCurrent()) setPending(null);
            throw new Error('Operação não registrada; a pendência foi liberada. Corrija os dados e tente novamente. ' + pdvErrorMessage(error));
          }
          if (resolution.data !== true) throw new Error('Não foi possível conciliar a operação pendente. Atualize e tente confirmar novamente.');
        } else throw error;
      }
      store.clear();
      if (!stillCurrent()) return;
      setPending(null);
      setNotice(request.action === 'abrir' ? 'Caixa aberto.' : request.action === 'fechar' ? 'Caixa fechado. O relatório está no histórico.' : request.action === 'devolver' ? 'Devolução financeira registrada nesta sessão.' : 'Movimentação registrada.');
      setAmount(''); setReason(''); setCounted(''); setNotes(''); setSupervisorPin(''); setSelectedId('');
      if (request.action === 'devolver') { setRefundData(null); setRefundSaleId(''); setRefundMethod(''); setRefundAmount(''); setRefundReason(''); }
      if (request.action === 'fechar' && request.supervised) onManageSession?.(null);
      window.dispatchEvent(new Event('distrihub:cash-changed'));
      try { await refresh(true); } catch (e) { if (stillCurrent()) setError('Operação confirmada, mas a atualização falhou. Clique em Atualizar. ' + pdvErrorMessage(e)); }
    } catch (e) { if (stillCurrent()) setError(pdvErrorMessage(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function authorization() {
    if (canManage) return null;
    return <div className="cash-fields">
      <label>Responsável (gerente ou administrador)<select value={supervisorId} onChange={e => setSupervisorId(e.target.value)} disabled={busy}>
        <option value="">Selecione o responsável</option>
        {managers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label>PIN do responsável<input type="password" autoComplete="off" value={supervisorPin} onChange={e => setSupervisorPin(e.target.value)} disabled={busy} /></label>
    </div>;
  }

  if (!branchId) return <div className="panel-module"><h3>Caixa</h3><p>Selecione uma filial para abrir ou consultar o caixa.</p></div>;
  return <div className="panel-module cash-module">
    <div className="module-header"><span className="module-icon"><Wallet size={20} /></span><div><h3>Caixa</h3><p>{branchName} · Abertura, movimentações e fechamento por operador</p></div></div>
    <button type="button" className="rma-advance-btn" disabled={busy || loading} onClick={async () => {
      setLoading(true); setError(null);
      try { await refresh(); } catch (e) { setError(pdvErrorMessage(e)); } finally { setLoading(false); }
    }}><RefreshCw size={14} /> Atualizar</button>
    {error && <p className="otp-error-msg" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {canManage && canViewOverview && hasSnapshot.current && !error && <CashOverview timeZone={timeZone} key={branchId} branchId={branchId} branchName={branchName} sessions={sessions} movements={movements}
      history={history} readHistory={readHistory} isActive={isActive}
      onViewReport={(id, session) => { setHistorySelection(session); setSelectedId(id); reportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} />}
    {canManage && onManageSession && <section className="cash-card">
      <label>Caixa para operar<select aria-label="Caixa para operar" value={managedSessionId ?? ''} disabled={busy || loading || Boolean(pending)} onChange={e => {
        const session = sessions.find(item => item.id === e.target.value && !item.closed_at) ?? null;
        setSelectedId(session?.id ?? ''); onManageSession(session);
        setOpening('0'); setAmount(''); setReason(''); setCounted(''); setNotes(''); setSupervisorId(''); setSupervisorPin('');
        setRefundSaleId(''); setRefundMethod(''); setRefundAmount(''); setRefundReason('');
      }}>
        <option value="">Meu caixa</option>
        {otherOpenSessions.map(session => <option key={session.id} value={session.id}>{session.operator_name} · Caixa aberto</option>)}
      </select></label>
      <p>Selecione um caixa aberto para registrar movimentações ou fechar. {sharedCheckout ? 'O PDV usa o caixa próprio do operador quando aberto e o caixa disponível da filial nos demais casos.' : 'As vendas do PDV entram no caixa do operador conectado.'}</p>
      {current && onGoToPdv && !supervised && <button className="module-submit-btn" disabled={busy || loading || Boolean(pending)} onClick={onGoToPdv}>Ir ao PDV · Caixa de {current.operator_name}</button>}
      {managedSessionId && !current && !loading && <p role="alert">O caixa selecionado foi fechado ou não está mais disponível. Selecione outro caixa.</p>}
    </section>}
    {pending && <section className="cash-card"><p>Há uma operação com resultado ainda não confirmado: {pending.action} · {money.format(pending.amount)}. Confirme antes de iniciar outra operação.</p>
      {pendingMayNeedAuthorization && authorization()}<button className="module-submit-btn" disabled={busy || loading} onClick={() => void mutate(pending.action, true)}>Confirmar operação pendente</button>
    </section>}
    {loading && !hasSnapshot.current ? <p>Carregando caixa...</p> : <>
      {!current && !error && otherOpenSessions.length > 0 && <p role="status">{sharedCheckout ? 'Há um caixa aberto nesta filial que pode receber suas vendas.' : 'Abra seu próprio caixa antes de finalizar uma venda.'}</p>}
      {!current && !managedSessionId && actorKey && <section className="cash-card"><h4>Abrir caixa</h4><p>Informe o dinheiro disponível para troco. A abertura é registrada no nome do operador conectado. Pré-vendas não entram no saldo até serem finalizadas.</p>
        <form onSubmit={e => { e.preventDefault(); void mutate('abrir'); }} className="cash-fields">
          <label>Troco inicial (R$)<input inputMode="decimal" value={opening} onChange={e => setOpening(e.target.value)} disabled={busy || loading} required /></label>
          <button className="module-submit-btn" disabled={busy || loading || Boolean(pending)}>{busy ? 'Aguarde...' : 'Abrir caixa'}</button>
        </form>
      </section>}
      {current && <section className="cash-card"><h4>Caixa aberto · {current.operator_name}</h4><p>Aberto em {new Date(current.opened_at).toLocaleString('pt-BR', timeZone ? { timeZone: businessTimeZone(timeZone) } : undefined)}</p>
        <fieldset disabled={busy || loading || Boolean(pending)} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <form onSubmit={e => { e.preventDefault(); void mutate('movimentar'); }}>
          <h4>Registrar movimentação</h4><div className="cash-fields">
            <label>Tipo<select value={kind} onChange={e => setKind(e.target.value as typeof kind)} disabled={busy}><option value="sangria">Sangria (retirada)</option><option value="suprimento">Suprimento (entrada)</option></select></label>
            <label>Valor (R$)<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} required disabled={busy} /></label>
            <label>Motivo<input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} required disabled={busy} /></label>
          </div>{kind === 'sangria' && authorization()}<button className="module-submit-btn" disabled={busy}>Registrar</button>
        </form>
        <form onSubmit={e => { e.preventDefault(); void mutate('devolver'); }}>
          <h4>Registrar devolução financeira</h4>
          <p>A devolução fica vinculada à venda original e à sessão aberta. O caixa já fechado permanece imutável. Vendas faturadas e devoluções de estoque precisam do fluxo correspondente.</p>
          {history && <>
            <button type="button" className="rma-advance-btn" onClick={() => void loadRefundData()} disabled={refundReading}>
              {refundReading ? 'Consultando vendas…' : refundData ? 'Atualizar vendas para devolução' : 'Consultar vendas para devolução'}
            </button>
            {refundReadError && <p role="alert">{refundReadError}</p>}
          </>}
          {(!history || refundData) && <>
          <div className="cash-fields">
            <label>Venda<select value={refundSaleId} onChange={e => { setRefundSaleId(e.target.value); setRefundMethod(''); setRefundAmount(''); }} required disabled={busy}>
              <option value="">Selecione uma venda elegível</option>
              {refundableSales.map(sale => {
                const remaining = eligiblePayments(sale.id).reduce((sum, original) => sum + paymentRemaining(original), 0);
                return <option key={sale.id} value={sale.id}>#{(sale.sale_number ? String(sale.sale_number).padStart(6, '0') : sale.id.slice(0, 8).toUpperCase())} · {money.format(remaining)} restantes</option>;
              })}
            </select></label>
            {selectedRefundSale && refundOriginal && <>
              <label>Forma da devolução<select value={refundOriginal.payment_method} onChange={e => { setRefundMethod(e.target.value); setRefundAmount(''); }} disabled={busy}>
                {refundPayments.map(original => <option key={original.payment_method} value={original.payment_method}>{cashPaymentLabels[original.payment_method] ?? original.payment_method} · {money.format(paymentRemaining(original))} disponíveis</option>)}
              </select></label>
              <label>Valor da devolução (máx. {money.format(refundRemaining)})<input inputMode="decimal" value={refundAmount} onChange={e => setRefundAmount(e.target.value)} required disabled={busy} /></label>
              <label>Motivo<input value={refundReason} onChange={e => setRefundReason(e.target.value)} maxLength={500} required disabled={busy} /></label>
              <p>Forma de saída: {cashPaymentLabels[refundOriginal.payment_method] ?? refundOriginal.payment_method} (mesma forma da venda).</p>
            </>}
          </div>
          {authorization()}
          <button className="module-submit-btn" disabled={busy || !selectedRefundSale || !refundAmount || !refundReason.trim()}>Registrar devolução</button>
          </>}
        </form>
        <form onSubmit={e => { e.preventDefault(); void mutate('fechar'); }}>
          <h4>Fechar caixa</h4><p>Dinheiro esperado: <strong>{money.format(currentExpected)}</strong></p>
          <div className="cash-fields"><label>Dinheiro contado (R$)<input inputMode="decimal" value={counted} onChange={e => setCounted(e.target.value)} required disabled={busy} /></label>
            <label>Observação / justificativa da diferença<input value={notes} onChange={e => setNotes(e.target.value)} maxLength={500} disabled={busy} /></label></div>
          {closingHasDifference && <><p>O valor contado difere do esperado. {canManage ? 'Informe o motivo para fechar.' : 'Informe o motivo e a autorização para fechar.'}</p>{authorization()}</>}
          <button className="module-submit-btn" disabled={busy}>Confirmar fechamento</button>
        </form>
        </fieldset>
      </section>}
      <section className="cash-card" ref={reportRef}><h4>Histórico e relatório</h4>
      {history && <button type="button" className="rma-advance-btn" onClick={() => setShowClosed(value => !value)}>
        {showClosed ? 'Ocultar caixas fechados' : 'Consultar caixas fechados'}
      </button>}
      {history && showClosed && <div className="cash-fields">
        {closedHistory.error ? <p role="alert">Não foi possível carregar o histórico. <button type="button" onClick={closedHistory.retry}>Tentar novamente</button></p>
          : !closedHistory.data ? <p role="status">Carregando histórico…</p>
          : !closedHistory.data.total ? <p>Nenhum caixa fechado.</p> : <>
            <button type="button" className="rma-advance-btn" disabled={closedPage===0} onClick={() => setClosedPage(closedPage-1)}>Página anterior dos caixas fechados</button>
            <span>Página {closedPage+1} de {closedPageCount}</span>
            <button type="button" className="rma-advance-btn" disabled={closedPage>=closedPageCount-1} onClick={() => setClosedPage(closedPage+1)}>Próxima página dos caixas fechados</button>
          </>}
      </div>}
      <label>Caixa<select value={selected?.id ?? ''} onChange={e => {
        const id = e.target.value;
        setHistorySelection(closedSessions.find(session => session.id === id) ?? null);
        setSelectedId(id);
      }}>
        {!selected && <option value="">Selecione um caixa</option>}
        {[...new Map([...sessions, ...closedSessions, ...(historySelection ? [historySelection] : [])].map(s => [s.id,s])).values()].map(s =>
          <option key={s.id} value={s.id}>{new Date(s.opened_at).toLocaleString('pt-BR', timeZone ? { timeZone: businessTimeZone(timeZone) } : undefined)} · {s.operator_name} · {s.closed_at ? 'Fechado' : 'Aberto'}</option>)}
      </select></label>
      {selected && paged && !selectedReport && (reportError
        ? <p role="alert">{reportError} <button type="button" onClick={() => setReportRetry(value => value + 1)}>Tentar novamente</button></p>
        : <p role="status">Carregando relatório…</p>)}
      {reportSession && (!paged || selectedReport) && <>
        {reportSession.actor_key !== actorKey && <p>Caixa aberto por {reportSession.operator_name}. {reportSession.history_complete === false ? 'Aqui são exibidas as vendas finalizadas por você neste caixa compartilhado.' : 'Cada venda identifica o colaborador que a finalizou.'}</p>}
        <h4>Vendas deste caixa</h4>
        <div className="stock-table-wrap"><table className="rma-table"><thead><tr><th>Venda</th><th>Cliente</th><th>Finalizado por</th><th>Total</th><th>Status</th></tr></thead><tbody>
          {selectedSales.map(({ sale, movement }) => {
            const items = selectedReport?.rows.get(sale.id) ?? sale.items;
            const saleNumber = sale.sale_number ?? sale.id.slice(0, 8).toUpperCase();
            const finalizer = movement.performed_by_name || 'Não registrado';
            const salesperson = sale.salesperson_id && salespeople.find(person => person.id === sale.salesperson_id);
            const expanded = expandedSale?.sessionId === reportSession.id && expandedSale.saleId === sale.id;
            const detailsId = `cash-sale-details-${reportSession.id}-${sale.id}`;
            return <Fragment key={sale.id}>
              <tr>
                <td><button type="button" className="rma-advance-btn" aria-label={`Detalhes da venda #${saleNumber}`}
                  aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
                  onClick={() => setExpandedSale(expanded ? null : { sessionId: reportSession.id, saleId: sale.id })}>
                  #{saleNumber} <ChevronDown size={14} aria-hidden="true" />
                </button></td>
                <td>{sale.customer_name}</td>
                <td>{finalizer}</td>
                <td>{money.format(Number(sale.total) + Number(sale.freight_fee ?? 0))}</td>
                <td>{sale.status}</td>
              </tr>
              {expanded && <tr><td id={detailsId} colSpan={5}>
                <p><strong>Finalizado por:</strong> {finalizer}</p>
                {salesperson && <p><strong>Vendedor responsável:</strong> {salesperson.name}</p>}
                <strong>Produtos da venda</strong>
                {items?.length ? <ul>{items.map((item, index) =>
                  <li key={`${item.product_id}-${index}`}>{item.name} · Qtd. {item.quantity}</li>
                )}</ul> : <p>{needsReportItems && !selectedReport && !reportError
                  ? 'Carregando os produtos da venda…' : 'Produtos indisponíveis no registro da venda.'}</p>}
              </td></tr>}
            </Fragment>;
          })}
          {!selectedSales.length && <tr><td colSpan={5}>{selectedMovements.some(m => m.kind === 'venda')
            ? 'Os detalhes das vendas deste caixa estão indisponíveis.'
            : 'Nenhuma venda registrada neste caixa.'}</td></tr>}
        </tbody></table></div>
        {needsReportItems && reportError && <p role="alert">{reportError} <button type="button" className="rma-advance-btn"
          onClick={() => setReportRetry(value => value + 1)}>Tentar carregar produtos</button></p>}
        {reportSession.history_complete !== false && <>
        <div className="cash-summary"><div><small>Troco inicial</small><strong>{money.format(reportSession.opening_amount)}</strong></div>
          {Object.entries(totals).map(([key, value]) => <div key={key}><small>{cashPaymentLabels[key] ?? key} · líquido</small><strong>{money.format(value)}</strong></div>)}
          <div className="cash-day-total"><small>Total do dia</small><strong>{money.format(dayTotal)}</strong><small>{today.split('-').reverse().join('/')} · {reportSession.operator_name}</small></div>
          <div><small>Dinheiro esperado</small><strong>{money.format(reportSession.expected_amount ?? expected)}</strong></div>
          {reportSession.closed_at && <><div><small>Dinheiro contado</small><strong>{money.format(reportSession.counted_amount ?? 0)}</strong></div><div><small>Diferença</small><strong>{money.format(reportSession.difference ?? 0)}</strong></div></>}
        </div>
        <p>O líquido em dinheiro inclui sangrias e suprimentos. Faturado é valor a receber e não compõe o dinheiro do caixa.</p>
        <p>O total do dia soma as vendas de hoje do operador nesta filial, incluindo faturado e descontando estornos e devoluções do dia. Não inclui troco inicial, sangrias ou suprimentos.</p>
        <button className="rma-advance-btn" disabled={needsReportItems && !selectedReport}
          onClick={() => { try { printCashReport(reportSession, selectedMovements, branchName, timeZone, selectedSales.map(({ sale }) => ({
            ...sale, items: selectedReport?.rows.get(sale.id) ?? sale.items,
          }))); } catch (e) { setError(pdvErrorMessage(e)); } }}><Printer size={14} /> Imprimir relatório</button>
        </>}
        <div className="stock-table-wrap"><table className="rma-table"><thead><tr><th>Data</th><th>Tipo</th><th>Colaborador</th><th>Pagamento</th><th>Valor</th><th>Motivo / pedido</th></tr></thead><tbody>
          {selectedMovements.length ? selectedMovements.map(m => <tr key={m.id}><td>{new Date(m.created_at).toLocaleString('pt-BR', timeZone ? { timeZone: businessTimeZone(timeZone) } : undefined)}</td><td>{m.kind}</td><td>{m.performed_by_name || 'Não registrado'}</td><td>{cashPaymentLabels[m.payment_method] ?? m.payment_method}</td><td>{money.format(m.amount)}</td><td>{m.reason}{m.sale_id && ` · #${m.sale_id.slice(0, 8).toUpperCase()}`}</td></tr>) : <tr><td colSpan={6}>Nenhuma movimentação.</td></tr>}
        </tbody></table></div>
      </>}
      </section>
    </>}
  </div>;
}
