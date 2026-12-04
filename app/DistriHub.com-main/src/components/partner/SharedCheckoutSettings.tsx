import { useEffect, useRef, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';

export function SharedCheckoutSettings({ isActive }: { isActive: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const saving = useRef(false);

  useEffect(() => {
    if (!isActive) return;
    let active = true;
    setEnabled(null);
    setConfirming(false);
    setPassword('');
    setError('');
    setNotice('');

    async function read() {
      try {
        if (!supabase) throw new Error();
        const { data, error } = await supabase.rpc('read_partner_shared_checkout');
        if (error || typeof data !== 'boolean') throw new Error();
        if (active) setEnabled(data);
      } catch {
        if (active) setError('Não foi possível consultar o modo do caixa.');
      }
    }

    void read();
    return () => { active = false; };
  }, [isActive, revision]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!supabase || !isActive || !confirming || enabled === null || !password || saving.current) return;
    const desired = !enabled;
    saving.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('set_partner_shared_checkout', {
        p_enabled: desired,
        p_owner_password: password,
      });
      if (error) throw new Error('Não foi possível alterar o modo do caixa.');
      if (data !== desired) throw new Error('Senha da Área do proprietário incorreta ou acesso temporariamente bloqueado.');
      setEnabled(desired);
      setConfirming(false);
      setNotice(desired ? 'Caixa compartilhado ativado.' : 'Caixa próprio por operador ativado.');
      window.dispatchEvent(new Event('distrihub:cash-changed'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível alterar o modo do caixa.');
    } finally {
      saving.current = false;
      setPassword('');
      setBusy(false);
    }
  }

  return <section className="module-card">
    <h3>Caixa compartilhado</h3>
    <p>Quando ativado, quem estiver sem caixa próprio pode vender pelo caixa aberto da mesma filial. As vendas identificam quem as finalizou.</p>
    {enabled !== null && <>
      <p>Modo atual <strong>{enabled ? 'Caixa compartilhado' : 'Caixa próprio por operador'}</strong></p>
      {!confirming && <button type="button" className="rma-advance-btn" disabled={busy}
        onClick={() => { setConfirming(true); setError(''); setNotice(''); }}>
        {enabled ? 'Desativar caixa compartilhado' : 'Ativar caixa compartilhado'}
      </button>}
      {confirming && <form className="rma-form" onSubmit={save}>
        <label>Senha da Área do proprietário<input type="password" autoComplete="current-password" value={password}
          onChange={event => setPassword(event.target.value)} required disabled={busy} /></label>
        <button className="module-submit-btn" disabled={busy}>{busy ? 'Salvando…' : 'Confirmar alteração'}</button>
        <button type="button" className="rma-advance-btn" disabled={busy}
          onClick={() => { setConfirming(false); setPassword(''); setError(''); }}>Cancelar</button>
      </form>}
    </>}
    {enabled === null && !error && <p role="status">Consultando modo do caixa…</p>}
    {error && <p role="alert">{error}{enabled === null && <> <button type="button" onClick={() => setRevision(value => value + 1)}>Tentar novamente</button></>}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
