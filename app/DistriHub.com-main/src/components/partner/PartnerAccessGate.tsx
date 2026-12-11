import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { Lock, Shield, UserCheck, X, Delete, Fingerprint } from 'lucide-react';
import type { PanelPreferences, PartnerIdentity } from '../../types';
import { supabase } from '../../lib/supabase';
import { authorizeOwner, authorizePin, rememberOperatorAccess, revokeOperatorSession, type PartnerAccess, type PinOperator } from '../../lib/partnerAccess';
import { registerOperatorUpdatePreparation } from '../../lib/appUpdateSession';
import { OperatorSelectionStore, OperatorSessionStore } from '../../lib/checkoutCash';
import './SinglePanelModal.css';

type Mode = 'employee' | 'owner';
type Props = {
  user: User | null;
  identity: PartnerIdentity | null;
  identityError?: string | null;
  panelTheme?: PanelPreferences['theme'];
  onRetryIdentity?: () => void;
  onSwitchAccount: () => Promise<void>;
  children: (operator: PinOperator | null, requestAccess: (mode: Mode) => void, accessLocked: boolean, selectBranch: (id: string) => Promise<void>) => ReactNode;
};

// Render the actual panel immediately, with operational access locked until
// confirmed. A saved operator selection is never an authorization.
export function PartnerAccessGate({ user, identity, identityError, panelTheme, onRetryIdentity, onSwitchAccount, children }: Props) {
  const scope = identity ? `${identity.authUserId}:${identity.companyUserId}` : '';
  const [authorized, setAuthorized] = useState<{ scope: string; access: PartnerAccess } | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState(false);
  const [restoreRevision, setRestoreRevision] = useState(0);
  const current = authorized?.scope === scope ? authorized.access : null;
  const currentRef = useRef(current);
  const generation = useRef({ value: 0 });
  currentRef.current = current;
  async function selectBranch(id: string) {
    const previous = currentRef.current;
    if (!identity || previous?.kind !== 'employee' || !previous.operator.canAccessAllBranches || !id) throw new Error('Filial não autorizada.');
    const access = await authorizePin(identity, previous.operator.id, previous.operator.name, previous.operator.pin, id);
    if (currentRef.current !== previous) throw new Error('O operador mudou. Selecione a filial novamente.');
    await allow(access.kind === 'employee' ? { ...access, operator: { ...access.operator, sessionExpiresAt: previous.operator.sessionExpiresAt } } : access);
  }
  async function allow(access: PartnerAccess) {
    if (!identity) return;
    const attempt = ++generation.current.value;
    let remembered = access;
    try { remembered = await rememberOperatorAccess(access); } catch { /* Keep the verified access in memory if persistence is unavailable. */ }
    if (attempt !== generation.current.value) return;
    try {
      const store = new OperatorSessionStore(sessionStorage, scope);
      const previous = store.read();
      store.clear();
      if (remembered.kind === 'employee' && remembered.operator.sessionExpiresAt) store.save({
        operatorId: remembered.operator.id, operatorName: remembered.operator.name, branchId: remembered.operator.branchId,
        credential: remembered.operator.pin, expiresAt: remembered.operator.sessionExpiresAt,
      });
      if (previous && (remembered.kind !== 'employee' || previous.credential !== remembered.operator.pin)) {
        await revokeOperatorSession(previous.credential);
      }
    } catch { /* Storage failure must not discard the currently verified access. */ }
    if (attempt !== generation.current.value) return;
    try { new OperatorSelectionStore(sessionStorage, scope).save({
      operatorId: access.kind === 'employee' ? access.operator.id : null,
      branchId: access.kind === 'employee' ? access.operator.branchId : '',
    }); } catch { /* PIN and password are never persisted. */ }
    setAuthorized({ scope, access: remembered });
    setMode(null);
  }
  useEffect(() => {
    const lifetime = generation.current;
    const attempt = ++lifetime.value;
    let live = true;
    setRestoreError(false);
    setRestoring(false);
    if (identity && user) {
      const expectedIdentity = identity;
      let saved: ReturnType<OperatorSessionStore['read']> = null;
      try { saved = new OperatorSessionStore(sessionStorage, scope).read(); } catch { /* Locked until PIN confirmation. */ }
      if (saved) {
        setRestoring(true);
        const session = saved;
        void authorizePin(expectedIdentity, session.operatorId, session.operatorName, session.credential, session.branchId)
          .then(access => {
            if (!live || attempt !== lifetime.value || access.kind !== 'employee') return;
            setAuthorized({ scope, access: { kind: 'employee', operator: { ...access.operator, sessionExpiresAt: session.expiresAt } } });
          })
          .catch(() => {
            if (live && attempt === lifetime.value) setRestoreError(true);
          })
          .finally(() => {
            if (live && attempt === lifetime.value) setRestoring(false);
          });
      }
    }
    return () => { live = false; lifetime.value++; };
  }, [scope, user, identity, restoreRevision]);
  useEffect(() => {
    if (!identity || current?.kind !== 'employee') return;
    const access = current;
    return registerOperatorUpdatePreparation(identity.authUserId, async () => {
      if (mode) throw new Error('Conclua ou cancele a troca de operador antes de atualizar.');
      const attempt = generation.current.value;
      const unchanged = () => {
        if (generation.current.value !== attempt || currentRef.current !== access) {
          throw new Error('O operador mudou. Confira o acesso antes de atualizar.');
        }
      };
      const verified = await authorizePin(identity, access.operator.id, access.operator.name, access.operator.pin, access.operator.branchId);
      unchanged();
      if (verified.kind !== 'employee') throw new Error('Confirme o operador antes de atualizar.');
      const remembered = await rememberOperatorAccess({ kind: 'employee', operator: { ...verified.operator, sessionExpiresAt: access.operator.sessionExpiresAt } });
      unchanged();
      if (remembered.kind !== 'employee' || !remembered.operator.sessionExpiresAt || !remembered.operator.pin.startsWith('ops_')) {
        throw new Error('Não foi possível preparar seu operador para a atualização. Tente novamente sem fechar o app.');
      }
      try {
        const store = new OperatorSessionStore(sessionStorage, scope);
        store.save({ operatorId: remembered.operator.id, operatorName: remembered.operator.name, branchId: remembered.operator.branchId,
          credential: remembered.operator.pin, expiresAt: remembered.operator.sessionExpiresAt });
        const saved = store.read();
        if (!saved || saved.credential !== remembered.operator.pin || saved.operatorId !== remembered.operator.id || saved.branchId !== remembered.operator.branchId) throw new Error('Sessão não persistida.');
        new OperatorSelectionStore(sessionStorage, scope).save({ operatorId: saved.operatorId, branchId: saved.branchId });
      } catch {
        throw new Error('Não foi possível salvar a sessão do operador neste aparelho. Mantenha o app aberto e tente novamente.');
      }
      unchanged();
    });
  }, [identity, current, scope, mode]);
  function requestAccess(nextMode: Mode) { generation.current.value++; setRestoring(false); setRestoreError(false); setMode(nextMode); }
  if (!identity || !user) return <div className="partner-panel" data-panel-theme={panelTheme}><p role="status">
    {identityError || 'Validando sua sessão…'}</p>
    {identityError && onRetryIdentity && <button type="button" className="module-submit-btn" onClick={onRetryIdentity}>Tentar novamente</button>}
  </div>;
  return <>
    {!current && restoring ? <div className="partner-panel" data-panel-theme={panelTheme}><p role="status">Retomando seu operador…</p></div> :
    !current && restoreError ? <div className="partner-panel" data-panel-theme={panelTheme}>
      <p role="alert">Não foi possível retomar seu operador. Confira a conexão e tente novamente. Se o acesso expirou ou foi alterado, confirme o PIN.</p>
      <button type="button" className="module-submit-btn" onClick={() => setRestoreRevision(value => value + 1)}>Retomar operador</button>
      <button type="button" className="rma-advance-btn" onClick={() => requestAccess('employee')}>Trocar operador por PIN</button>
    </div> :
    children(current?.kind === 'employee' ? current.operator : null, requestAccess, !current, selectBranch)
    }
    {mode && <PinAccessDialog key={`${scope}:${mode}`} mode={mode} panelTheme={panelTheme}
      identity={identity} user={user} onAuthorize={allow} onSwitchAccount={onSwitchAccount}
      onClose={() => setMode(null)} />}
  </>;
}

type DirectoryEntry = { id: string; name: string; active: boolean; branch_name: string | null; can_access_all_branches?: boolean };
type DialogProps = {
  mode: Mode; panelTheme?: PanelPreferences['theme']; identity: PartnerIdentity; user: User;
  onAuthorize: (access: PartnerAccess) => void | Promise<void>; onSwitchAccount: () => Promise<void>; onClose?: () => void;
};

const MOBILE_PIN_QUERY = '(max-width: 767px) and (pointer: coarse)';

export function PinAccessDialog({ mode, panelTheme, identity, user, onAuthorize, onSwitchAccount, onClose }: DialogProps) {
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [selected, setSelected] = useState(identity.salespersonId ?? '');
  const [pin, setPin] = useState('');
  const pinInput = useRef<HTMLInputElement>(null);
  const [mobilePin, setMobilePin] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(MOBILE_PIN_QUERY).matches));
  useEffect(() => {
    if (mode !== 'employee' || typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia(MOBILE_PIN_QUERY);
    const sync = () => setMobilePin(query.matches);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, [mode]);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [directoryError, setDirectoryError] = useState('');
  useEffect(() => {
    if (mode === 'employee' && !mobilePin && selected && !loading && !directoryError) pinInput.current?.focus();
  }, [mode, mobilePin, selected, loading, directoryError]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const pending = useRef(false);
  const generation = useRef({ value: 0 });
  useEffect(() => {
    if (mode !== 'employee') return;
    const lifetime = generation.current;
    let live = true;
    setLoading(true); setDirectoryError('');
    async function load() {
      try {
        if (!supabase) throw new Error('Serviço indisponível.');
        const { data, error: cause } = await supabase.rpc('list_partner_operator_directory');
        if (cause) throw cause;
        if (!Array.isArray(data)) throw new Error('Lista inválida.');
        if (!live) return;
        const rows = (data ?? []) as DirectoryEntry[];
        setDirectory(rows);
        let saved = identity.salespersonId ?? '';
        try { saved ||= new OperatorSelectionStore(sessionStorage, `${identity.authUserId}:${identity.companyUserId}`).read()?.operatorId ?? ''; }
        catch { /* PIN must still be entered. */ }
        setSelected(current => rows.some(row => row.id === current && row.active) ? current : rows.some(row => row.id === saved && row.active) ? saved : '');
      } catch { if (live) setDirectoryError('Não foi possível carregar os colaboradores. Tente novamente.'); }
      finally { if (live) setLoading(false); }
    }
    void load();
    return () => { live = false; lifetime.value++; };
  }, [identity.authUserId, identity.companyUserId, identity.salespersonId, retry, mode]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const refresh = () => { if (!pending.current) setRetry(value => value + 1); };
    window.addEventListener('focus', refresh);
    window.addEventListener('distrihub:operators-changed', refresh);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('distrihub:operators-changed', refresh); };
  }, []);
  useEffect(() => {
    generation.current.value++; pending.current = false; setBusy(false);
    setPin(''); setPassword(''); setError('');
  }, [mode, selected]);
  function close() { if (!pending.current) onClose?.(); }
  async function exitAccount() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try { await onSwitchAccount(); }
    catch { setError('Não foi possível sair da conta. Tente novamente.'); }
    finally { pending.current = false; setBusy(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current || (mode === 'employee' && (loading || Boolean(directoryError) || !directory.some(row => row.id === selected && row.active)))) return;
    if (mode === 'employee' && !/^\d{4,8}$/.test(pin)) { setError('Digite um PIN de 4 a 8 números.'); return; }
    pending.current = true; setBusy(true); setError('');
    const attempt = ++generation.current.value;
    try {
      if (mode === 'owner' && identity.salespersonId) { await onSwitchAccount(); return; }
      const access = mode === 'owner'
        ? await authorizeOwner(identity, user, password)
        : await authorizePin(identity, selected, directory.find(row => row.id === selected)?.name ?? 'Colaborador', pin);
      if (attempt === generation.current.value) { setPin(''); setPassword(''); await onAuthorize(access); }
    } catch (cause) {
      if (attempt === generation.current.value) setError(cause instanceof Error ? cause.message : 'Não foi possível confirmar o acesso.');
    } finally {
      if (attempt === generation.current.value) { pending.current = false; setBusy(false); }
    }
  }
  const owner = mode === 'owner';
  return <div className="modal-backdrop" onClick={close}>
    <div className={`modal-content single-panel-modal access-card-modal${owner ? '' : ' operator-pin-modal'}`} data-panel-theme={panelTheme} role="dialog" aria-modal="true"
      aria-labelledby="operator-access-title" onClick={event => event.stopPropagation()}>
      <div className="single-panel-header"><h3 id="operator-access-title">
        {owner ? <Shield size={18} /> : <UserCheck size={18} />}{' '}
        {owner ? 'Acesso do proprietário' : 'Acesso do colaborador'}</h3>
        {onClose && <button type="button" aria-label="Fechar" disabled={busy} onClick={close}><X size={18} /></button>}
      </div>
      <div className="single-panel-body">
        <form onSubmit={submit} className="single-panel-form">
          <div className="access-card-intro">
            {owner ? <Shield size={30} aria-hidden="true" /> : <Fingerprint size={30} aria-hidden="true" />}
            <p>{!owner ? 'Selecione seu nome e digite o PIN.' : identity.salespersonId
              ? 'Para liberar o acesso geral, entre com a conta do proprietário.'
              : 'Informe a senha da Área do proprietário. Se ainda não cadastrou uma senha exclusiva em Configurações, use sua senha de login.'}</p>
          </div>
          {!owner ? <>
            <label>Colaborador<select aria-label="Colaborador" value={selected} disabled={busy || loading} onChange={event => setSelected(event.target.value)} required>
              <option value="">{loading ? 'Carregando…' : 'Selecione seu nome'}</option>
              {directory.map(row => <option key={row.id} value={row.id} disabled={!row.active}>{row.name} — {row.branch_name ?? 'Filial não definida'}{row.can_access_all_branches ? ' · Todas as filiais autorizadas' : ''}{!row.active ? ' · Inativo' : ''}</option>)}
            </select></label>
            <button type="button" className="single-panel-secondary" disabled={busy || loading} onClick={() => setRetry(value => value + 1)}>Atualizar operadores</button>
            <label><span><Lock size={14} /> PIN de acesso</span><input aria-label="PIN de acesso" ref={pinInput} type="password" inputMode={mobilePin ? "none" : "numeric"} readOnly={mobilePin} autoComplete="off"
              value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))} minLength={4} maxLength={8} required disabled={busy} className="operator-pin-input" /></label>
            {mobilePin && <div className="operator-pin-keypad" role="group" aria-label="Teclado numérico do PIN">
              {['1','2','3','4','5','6','7','8','9','clear','0','delete'].map(key =>
                <button key={key} type="button" disabled={busy || (key !== 'clear' && key !== 'delete' && pin.length >= 8)}
                  aria-label={key === 'clear' ? 'Limpar PIN' : key === 'delete' ? 'Apagar último dígito' : key}
                  onClick={() => setPin(value => key === 'clear' ? '' : key === 'delete' ? value.slice(0,-1) : (value + key).slice(0,8))}>
                  {key === 'clear' ? <span>Limpar</span> : key === 'delete' ? <Delete size={21} aria-hidden="true" /> : key}
                </button>)}
            </div>}
            {directoryError && <p role="alert">{directoryError} <button type="button" className="single-panel-secondary" onClick={() => setRetry(value => value + 1)}>Tentar novamente</button></p>}
            {!loading && !directoryError && directory.length === 0 && <p role="status">Nenhum colaborador ativo disponível nesta conta. Verifique o cadastro na Área do proprietário.</p>}
          </> : !identity.salespersonId && (
            <label><span><Lock size={14} aria-hidden="true" /> Senha do proprietário</span><input aria-label="Senha do proprietário" type="password" autoComplete="current-password" value={password}
              onChange={event => setPassword(event.target.value)} required disabled={busy} /></label>
          )}
          {error && <p role="alert" className="otp-error-msg">{error}</p>}
          <button className="single-panel-confirm" disabled={busy || (!owner && (loading || Boolean(directoryError) || !directory.some(row => row.active)))}>
            {busy ? 'Conferindo…' : owner ? identity.salespersonId ? 'Entrar com a conta do proprietário' : 'Confirmar proprietário' : 'Entrar na minha filial'}
          </button>
          <p className="access-card-footer"><Shield size={14} aria-hidden="true" /> Acesso protegido</p>
          {onClose && <button type="button" className="single-panel-secondary" disabled={busy} onClick={close}>Cancelar</button>}
          {!onClose && <button type="button" className="single-panel-secondary" disabled={busy} onClick={() => void exitAccount()}>Sair da conta</button>}
        </form>
      </div>
    </div>
  </div>;
}
