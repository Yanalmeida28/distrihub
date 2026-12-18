import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { SaasSubscription } from '../lib/saas';

export function useSaasSubscription(companyId: string | null | undefined) {
  const [result, setResult] = useState<{ companyId: string; subscription: SaasSubscription } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const inFlight = useRef<{ companyId: string; request: number; startedAt: number; promise: Promise<void> } | null>(null);
  const lastSuccess = useRef<{ companyId: string; at: number } | null>(null);
  // Automatic checks may share a pending read. Explicit checks after billing
  // changes always start a new request, so a pre-change response cannot win.
  const refresh = useCallback(async (reusePending = false) => {
    if (!companyId || !supabase) { setLoading(false); return; }
    const pending = inFlight.current;
    // A slow/hung automatic check must not suppress the next scheduled check.
    const startedAt = Date.now();
    if (reusePending && pending?.companyId === companyId && startedAt - pending.startedAt < 15_000) return pending.promise;
    const request = ++sequence.current;
    const client = supabase;
    const promise = (async () => {
      try {
        const { data, error: rpcError } = await client.rpc('get_partner_subscription', { p_company_id: companyId });
        if (rpcError) throw rpcError;
        if (!data || typeof data.can_access !== 'boolean' || !Array.isArray(data.features)) throw new Error('Resposta de assinatura inválida.');
        if (request !== sequence.current) return;
        lastSuccess.current = { companyId, at: Date.now() };
        setResult({ companyId, subscription: data as SaasSubscription });
        setError(null);
      } catch (failure) {
        if (request !== sequence.current) return;
        // A failed entitlement refresh closes operational access until checked again.
        lastSuccess.current = null;
        setResult(null);
        setError(failure instanceof Error ? failure.message : 'Não foi possível verificar a assinatura.');
      } finally { if (request === sequence.current) setLoading(false); }
    })();
    inFlight.current = { companyId, request, startedAt, promise };
    try { await promise; }
    finally { if (inFlight.current?.request === request) inFlight.current = null; }
  }, [companyId]);
  useEffect(() => {
    const requests = sequence;
    setLoading(true);
    setResult(null);
    lastSuccess.current = null;
    void refresh(true);
    const canCheck = () => document.visibilityState === 'visible';
    const onReturn = () => {
      if (!canCheck()) return;
      const recent = lastSuccess.current;
      if (recent && recent.companyId === companyId && Date.now() - recent.at < 5_000) return;
      void refresh(true);
    };
    const timer = window.setInterval(onReturn, 60_000);
    const onOnline = () => { if (canCheck()) void refresh(true); };
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      requests.current++;
      inFlight.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [companyId, refresh]);
  return { subscription: result && result.companyId === companyId ? result.subscription : null, error, loading, refresh };
}
