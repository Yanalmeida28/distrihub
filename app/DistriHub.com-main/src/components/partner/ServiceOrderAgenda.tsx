import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarDays, Ellipsis, Plus, SlidersHorizontal } from 'lucide-react';
import { useSessionDraftState } from '../../hooks/useSessionDraft';
import { supabase } from '../../lib/supabase';
import type { PartnerCustomer } from '../../types';
import type { ServiceScheduleVisit } from '../../lib/serviceOrders';
import { shiftAdminDay } from '../../lib/adminDashboard';
import './ServiceOrderAgenda.css';

const frequencies = {
  once: 'Uma vez',
  weekly: 'Toda semana',
  monthly: 'Todo mês',
  '30days': 'A cada 30 dias',
  '60days': 'A cada 60 dias',
  '90days': 'A cada 90 dias',
};
type Frequency = keyof typeof frequencies;
export type AgendaVisit = ServiceScheduleVisit & {
  customer_id: string;
  customer: string;
  equipment: string;
  description: string;
  frequency: Frequency;
  technician_id: string | null;
  technician_name: string | null;
  scheduled_at: string;
  cancelled: boolean;
  order_id: string | null;
};
type Period = { start: string; end: string };
type AgendaData = Period & {
  today: string;
  visits: AgendaVisit[];
  paused: { id: string; customer: string; equipment: string }[];
  technicians: { id: string; name: string }[];
};
type Props = {
  active: boolean;
  branchId: string;
  customers: PartnerCustomer[];
  canStartOrder: boolean;
  onStartOrder: (visit: AgendaVisit) => void;
  onOpenOrder: (orderId: string) => Promise<void>;
};

const agendaDay = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const agendaTime = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const visitDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });

function errorMessage(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return fallback;
}

export function ServiceOrderAgenda({ active, branchId, customers, canStartOrder, onStartOrder, onOpenOrder }: Props) {
  const [data, setData] = useState<AgendaData>();
  const [period, setPeriod] = useState<Period>();
  const [filter, setFilter] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openActions, setOpenActions] = useState<string>();
  const [technician, setTechnician] = useState('');
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState<AgendaVisit>();
  const [confirmation, setConfirmation] = useState<{ visit: AgendaVisit; action: 'cancel' | 'pause' }>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>();
  const locked = useRef(false);
  const editingRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (moving || confirmation) editingRef.current?.focus(); }, [moving, confirmation]);
  const [createAttempt, setCreateAttempt] = useSessionDraftState<{ signature: string; id: string } | null>('service-agenda:create', null);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      try {
        if (!supabase) throw new Error('Serviço indisponível.');
        const { data: result, error } = await supabase.rpc('service_order_agenda', {
          p_branch: branchId, p_action: 'list', p_input: period ?? {},
        }).abortSignal(controller.signal);
        if (error || !result) throw error ?? new Error('A agenda não retornou os dados.');
        if (!controller.signal.aborted) setData(result as AgendaData);
      } catch (error) {
        if (!controller.signal.aborted) {
          setFeedback({ error: true, message: errorMessage(error, 'Não foi possível carregar a agenda.') });
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [active, branchId, period, revision]);

  async function change(
    action: 'create' | 'move' | 'cancel' | 'pause',
    input: Record<string, boolean | string | null>,
    message: string,
    onConfirmed?: () => void,
  ) {
    if (locked.current || !supabase) return;
    locked.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const { data: confirmed, error } = await supabase.rpc('service_order_agenda', {
        p_branch: branchId, p_action: action, p_input: input,
      });
      if (error || !confirmed) throw error ?? new Error('O servidor ainda não confirmou a alteração.');
      onConfirmed?.();
      refresh(value => value + 1);
      setFeedback({ error: false, message });
    } catch (error) {
      setFeedback({ error: true, message: errorMessage(error, 'Não foi possível confirmar a alteração. Tente novamente.') });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function revealDate(value: string) {
    const day = value.slice(0, 10);
    if (!data || day < data.start || day > data.end) setPeriod({ start: day, end: shiftAdminDay(day, 29) });
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    const form = new FormData(event.currentTarget);
    const values = {
      customer_id: String(form.get('customer')),
      technician_id: String(form.get('technician') || '') || null,
      equipment: String(form.get('equipment')).trim(),
      description: String(form.get('description')).trim(),
      frequency: String(form.get('frequency')),
      scheduled_at: String(form.get('scheduled_at')),
    };
    const signature = JSON.stringify(values);
    const attempt = createAttempt?.signature === signature ? createAttempt : { id: crypto.randomUUID(), signature };
    setCreateAttempt(attempt);
    void change('create', { ...values, schedule_id: attempt.id }, 'Serviço agendado.', () => {
      setCreateAttempt(null);
      setTechnician('');
      revealDate(values.scheduled_at);
      setCreating(false);
    });
  }

  function move(event: FormEvent<HTMLFormElement>, visit: AgendaVisit) {
    event.preventDefault();
    const scheduled_at = String(new FormData(event.currentTarget).get('scheduled_at'));
    void change('move', { schedule_id: visit.schedule_id, original_day: visit.original_day, scheduled_at }, 'Visita remarcada.', () => {
      revealDate(scheduled_at);
      setMoving(undefined);
    });
  }

  async function showOrder(orderId: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await onOpenOrder(orderId);
    } catch (error) {
      setFeedback({ error: true, message: errorMessage(error, 'Não foi possível abrir a OS.') });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const search = filter.trim().toLocaleLowerCase('pt-BR');
  const visits = data?.visits.filter(visit =>
    (!technician || (technician === 'unassigned' ? !visit.technician_id : visit.technician_id === technician)) &&
    `${visit.customer} ${visit.equipment} ${visit.description}`.toLocaleLowerCase('pt-BR').includes(search)) ?? [];
  const minDate = data ? `${data.today}T00:00` : undefined;

  function selectPeriod(start: string, end: string) {
    setFeedback(undefined);
    setPeriod({ start, end });
    setFiltersOpen(false);
    setOpenActions(undefined);
  }

  return <section className="partner-card service-agenda" aria-label="Agenda de serviços">
    <header className="service-agenda-heading">
      <h2><CalendarDays size={20} aria-hidden="true" /> Agenda de serviços</h2>
      <button type="button" className="partner-primary-btn" disabled={!data || busy} onClick={() => {
        setCreating(value => !value);
        setFeedback(undefined);
      }}>
        <Plus size={16} aria-hidden="true" /> {creating ? 'Fechar agendamento' : 'Agendar serviço'}
      </button>
    </header>
    {feedback && <p className={feedback.error ? 'service-agenda-error' : undefined} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
    {loading && <p role="status">Carregando agenda…</p>}
    {!data && !loading && <button type="button" className="rma-advance-btn" onClick={() => { setFeedback(undefined); refresh(value => value + 1); }}>Tentar novamente</button>}
    {data && <>
      {creating && <form className="rma-form service-agenda-fields" aria-label="Agendar serviço" onSubmit={create}>
        <label>Cliente<select name="customer" required disabled={busy}>
          <option value="">Selecione o cliente</option>
          {customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </select></label>
        <label>Responsável<select name="technician" disabled={busy}>
          <option value="">Sem responsável</option>
          {data.technicians.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        <label>Equipamento<input name="equipment" required maxLength={200} disabled={busy} /></label>
        <label>Primeira visita<input type="datetime-local" name="scheduled_at" required min={minDate} disabled={busy} /></label>
        <label>Frequência<select name="frequency" disabled={busy}>
          {Object.entries(frequencies).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label className="service-agenda-wide">Serviço a realizar<textarea name="description" required rows={2} maxLength={2000} disabled={busy} /></label>
        {!customers.length && <p className="service-agenda-wide">Cadastre um cliente para agendar.</p>}
        <button type="submit" className="partner-primary-btn" disabled={busy || !customers.length}>{busy ? 'Salvando…' : 'Salvar agendamento'}</button>
      </form>}

      <div className="service-agenda-quick" role="group" aria-label="Período da agenda">
        <button type="button" className="rma-advance-btn" aria-pressed={data.start === data.today && data.end === data.today}
          disabled={busy || loading} onClick={() => selectPeriod(data.today, data.today)}>Hoje</button>
        <button type="button" className="rma-advance-btn" aria-pressed={data.start === data.today && data.end === shiftAdminDay(data.today, 6)}
          disabled={busy || loading} onClick={() => selectPeriod(data.today, shiftAdminDay(data.today, 6))}>Próximos 7 dias</button>
        <button type="button" className="rma-advance-btn" aria-expanded={filtersOpen} aria-controls="service-agenda-filters"
          onClick={() => setFiltersOpen(value => !value)}><SlidersHorizontal size={16} aria-hidden="true" /> Filtros</button>
      </div>

      <form className="rma-form service-agenda-fields service-agenda-filter-form" aria-label="Filtrar agenda" key={`${data.start}:${data.end}`} onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const start = String(values.get('start'));
        const end = String(values.get('end'));
        if (!start || !end || start > end || end > shiftAdminDay(start, 61)) {
          setFeedback({ error: true, message: 'Escolha um período de até 62 dias, com a data inicial antes ou igual à final.' });
          return;
        }
        selectPeriod(start, end);
      }}>
        <div className="service-agenda-extra-filters" id="service-agenda-filters" data-expanded={filtersOpen}>
          <label>De<input type="date" name="start" defaultValue={data.start} required disabled={loading} /></label>
          <label>Até<input type="date" name="end" defaultValue={data.end} required disabled={loading} /></label>
          <label>Responsável<select value={technician} onChange={event => setTechnician(event.target.value)}>
            <option value="">Todos</option><option value="unassigned">Sem responsável</option>
            {data.technicians.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
        </div>
        <label>Buscar<input type="search" placeholder="Cliente, equipamento ou serviço" value={filter} onChange={event => setFilter(event.target.value)} /></label>
        <button className="rma-advance-btn service-agenda-apply-period" data-expanded={filtersOpen} type="submit" disabled={loading || busy}>Aplicar período</button>
      </form>

      {(confirmation || moving) && <div ref={editingRef} tabIndex={-1}>
        {confirmation && <div className="module-card" role="group" aria-label="Confirmar alteração na agenda">
          <p>{confirmation.action === 'cancel' ? 'Cancelar somente esta visita?' : 'Pausar as visitas desta série?'}</p>
          <div className="service-agenda-actions">
            <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => {
              const { visit, action } = confirmation;
              void change(action, { schedule_id: visit.schedule_id, original_day: visit.original_day, paused: true },
                action === 'cancel' ? 'Visita cancelada.' : 'Série pausada.', () => setConfirmation(undefined));
            }}>Confirmar</button>
            <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => setConfirmation(undefined)}>Voltar</button>
          </div>
        </div>}
        {moving && <form className="rma-form service-agenda-fields" aria-label="Remarcar visita" key={`${moving.schedule_id}:${moving.original_day}`} onSubmit={event => move(event, moving)}>
          <label>Nova data e horário<input type="datetime-local" name="scheduled_at" required min={minDate} defaultValue={moving.scheduled_at.slice(0, 16)} disabled={busy} /></label>
          <div className="service-agenda-actions">
            <button type="submit" className="partner-primary-btn" disabled={busy}>Salvar nova data</button>
            <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => setMoving(undefined)}>Voltar</button>
          </div>
        </form>}
      </div>}
      {!canStartOrder && <p>Conclua ou feche a OS em edição para abrir outra pela agenda.</p>}
      <div className="service-agenda-list">
        {visits.map((visit, index) => {
          const key = `${visit.schedule_id}:${visit.original_day}`;
          const day = visit.scheduled_at.slice(0, 10);
          const newDay = day !== visits[index - 1]?.scheduled_at.slice(0, 10);
          const time = new Date(`${visit.scheduled_at}Z`);
          const future = day > data.today;
          const expanded = openActions === key;
          const actionsId = `service-agenda-actions-${key}`;
          return <div className="service-agenda-visit-group" key={key}>
            {newDay && <h3 className="service-agenda-day">{day === data.today ? 'Hoje' : agendaDay.format(time)}</h3>}
            <article className="module-card service-agenda-visit">
              <div className="service-agenda-visit-heading">
                <strong>{visit.customer} · {visit.equipment}</strong>
                <time className="service-agenda-full-date" dateTime={visit.scheduled_at}>{visitDate.format(time)}</time>
                <time className="service-agenda-hour" dateTime={visit.scheduled_at}>{agendaTime.format(time)}</time>
              </div>
              <p>{visit.description}</p>
              <small>{[frequencies[visit.frequency], visit.technician_name || 'Sem responsável', visit.cancelled ? 'Cancelada' : visit.order_id ? 'OS aberta' : 'Agendada'].join(' · ')}</small>
              {visit.order_id ? <div className="service-agenda-actions">
                <button type="button" className="rma-advance-btn service-agenda-primary" disabled={busy} onClick={() => {
                  if (visit.order_id) void showOrder(visit.order_id);
                }}>Abrir OS</button>
              </div> : !visit.cancelled && <div className="service-agenda-actions service-agenda-visit-actions" data-future={future}>
                <button type="button" className="partner-primary-btn service-agenda-primary service-agenda-generate"
                  disabled={busy || !canStartOrder || future} onClick={() => {
                    try { onStartOrder(visit); } catch (error) {
                      setFeedback({ error: true, message: errorMessage(error, 'Não foi possível preparar a OS.') });
                    }
                  }}>Gerar OS</button>
                <button type="button" className="rma-advance-btn service-agenda-reschedule" disabled={busy} onClick={() => {
                  setConfirmation(undefined); setMoving(visit); setOpenActions(undefined);
                }}>Remarcar</button>
                <button type="button" className="rma-advance-btn service-agenda-more" aria-expanded={expanded} aria-controls={actionsId}
                  disabled={busy} onClick={() => setOpenActions(expanded ? undefined : key)}>
                  <Ellipsis size={18} aria-hidden="true" /> Mais ações
                </button>
                <div className="service-agenda-extra-actions" id={actionsId} data-expanded={expanded}>
                  <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => {
                    setMoving(undefined); setConfirmation({ visit, action: 'cancel' }); setOpenActions(undefined);
                  }}>Cancelar visita</button>
                  {visit.frequency !== 'once' && <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => {
                    setMoving(undefined); setConfirmation({ visit, action: 'pause' }); setOpenActions(undefined);
                  }}>Pausar série</button>}
                </div>
              </div>}
            </article>
          </div>;
        })}
      </div>
      {!loading && !visits.length && <p>Nenhuma visita encontrada no período.</p>}
      {data.paused.length > 0 && <section className="service-agenda-paused" aria-label="Séries pausadas">
        <h3>Séries pausadas</h3>
        {data.paused.map(series => <div key={series.id} className="service-agenda-actions">
          <span>{series.customer} · {series.equipment}</span>
          <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => void change('pause', { schedule_id: series.id, paused: false }, 'Série retomada.')}>Retomar série</button>
        </div>)}
      </section>}
    </>}
  </section>;
}
