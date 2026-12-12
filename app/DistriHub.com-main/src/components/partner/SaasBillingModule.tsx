import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, CreditCard } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { mercadoPagoCheckoutUrl, saasInvoiceLabels, saasStatusLabels } from '../../lib/saas';
import type { useSaasSubscription } from '../../hooks/useSaasSubscription';
import { money } from '../../utils';
import { DeviceSessions } from './DeviceSessions';

const date = (value: string | null) => value ? new Date(value).toLocaleDateString('pt-BR') : '—';
export function SaasBillingModule({ companyId, saas, isActive = true }: { companyId: string; isActive?: boolean; saas: ReturnType<typeof useSaasSubscription> }) {
  const { subscription, error, loading, refresh } = saas;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [checkoutReview, setCheckoutReview] = useState(false);
  const checkoutDialog = useRef<HTMLDialogElement>(null);
  const checkoutAllowed = isActive && subscription?.billing_mode === 'paid' && subscription.status !== 'suspended' && !subscription.provider_cancel_pending;
  const contractedAmount = subscription?.authorized_monthly_amount ?? subscription?.monthly_amount;
  const quotedAmount = subscription?.quoted_monthly_amount ?? subscription?.monthly_amount;
  const alreadyAuthorized = subscription?.provider_status === 'authorized';
  useEffect(() => {
    const dialog = checkoutDialog.current;
    if (checkoutReview && checkoutAllowed && dialog && !dialog.open) dialog.showModal();
    else if ((!checkoutReview || !checkoutAllowed) && dialog?.open) dialog.close();
    if (!checkoutAllowed && checkoutReview) setCheckoutReview(false);
  }, [checkoutReview, checkoutAllowed]);
  const [extraBranches, setExtraBranches] = useState('1');
  async function requestBranches() {
    if (!supabase || busy) return;
    setBusy(true); setMessage(null);
    try {
      const count = Number(extraBranches);
      if (!Number.isInteger(count) || count < 0 || count > 1000) throw new Error('Informe uma quantidade inteira entre 0 e 1000.');
      const { error: failure } = await supabase.rpc('request_saas_extra_branches', { p_extra_branches: count });
      if (failure) throw failure;
      setMessage('Solicitação enviada ao Super Admin. Nenhuma cobrança ou liberação foi feita.');
      await refresh();
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : 'Não foi possível solicitar filiais.'); }
    finally { setBusy(false); }
  }
  async function checkout() {
    if (!supabase || busy || !checkoutAllowed || loading) return;
    setBusy(true); setMessage(null);
    try {
      const { data, error: checkoutError } = await supabase.functions.invoke('saas-checkout', { body: {} });
      if (checkoutError) {
        if (checkoutError.context instanceof Response) {
          const details = await checkoutError.context.json().catch(() => null);
          throw new Error(details?.error ?? 'Não foi possível abrir o checkout.');
        }
        throw checkoutError;
      }
      const url = mercadoPagoCheckoutUrl(data?.checkoutUrl);
      if (!url) throw new Error(data?.error ?? 'Checkout indisponível. Tente atualizar a assinatura.');
      window.location.assign(url);
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : 'Não foi possível abrir o pagamento.'); }
    finally { setBusy(false); }
  }
  async function cancel() {
    if (!supabase || busy) return;
    setBusy(true); setMessage(null);
    try {
      const { error: cancelError } = await supabase.rpc('cancel_saas_renewal', { p_company_id: companyId });
      if (cancelError) throw cancelError;
      setCancelConfirm(false);
      setMessage('Renovação cancelada. O período já pago permanece disponível; o cancelamento no Mercado Pago será processado.');
      await refresh();
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : 'Falha ao cancelar.'); }
    finally { setBusy(false); }
  }
  return <section className="module-card subscription-card" aria-label="Cobrança da assinatura">
    <h3 className="saas-billing-main">Assinatura DistriHub</h3>
    {loading && <p role="status">Verificando assinatura...</p>}
    {error && <p role="alert">{error}</p>}
    {message && !checkoutReview && <p role="status">{message}</p>}
    {subscription && <>
      <div className="saas-billing-main">
      <p><strong>{saasStatusLabels[subscription.status]}</strong> · Plano {subscription.effective_plan}</p>
      <div className="subscription-details-grid">
        <p>{subscription.billing_mode === 'exempt' ? 'Conta isenta de cobrança' : `${money.format(subscription.monthly_amount)}/mês`}</p>
        <p>Filiais cadastradas: {subscription.branch_count ?? '—'} / {subscription.branch_limit ?? 'Sem limite'}</p>
        <p>{subscription.device_limit ?? '—'} dispositivos simultâneos por filial</p>
        <p>Adicionais pagos: {subscription.extra_branches ?? 0} · Liberados por pagamento: {subscription.funded_extra_branches ?? 0} · Cortesias: {subscription.courtesy_branches ?? 0}</p>
        {subscription.status === 'trial' && <p>Teste até: {date(subscription.trial_ends_at)}</p>}
        {subscription.paid_until && <p>Período pago até: {date(subscription.paid_until)}</p>}
        {subscription.billing_mode === 'paid' && <p>Próxima cobrança: {date(subscription.next_billing_at)}</p>}
        {subscription.admin_access_until && <p>Acesso liberado até: {date(subscription.admin_access_until)}</p>}
      </div>
      {subscription.quoted_monthly_amount !== undefined && subscription.billing_mode === 'paid' && <p>
        Valor da próxima autorização: <strong>{money.format(subscription.quoted_monthly_amount)}/mês</strong>.
        {' '}A autorização atual mantém o valor contratado até ser substituída. Alterações exigem nova autorização no Mercado Pago.
      </p>}
      {subscription.plan_id === 'enterprise' && <section className="module-card">
        <h4>Filiais adicionais</h4>
        <p>{subscription.included_branches ?? 5} filiais incluídas. Cada adicional pago custa {money.format(subscription.extra_branch_amount ?? 39.90)}/mês.</p>
        <label>Total desejado de filiais adicionais pagas<input type="number" min="0" max="1000" step="1" value={extraBranches} disabled={busy} onChange={e => setExtraBranches(e.target.value)} /></label>
        <p>Total proposto: {money.format(Number(subscription.base_monthly_amount ?? 249.90) + (Number(extraBranches) || 0) * Number(subscription.extra_branch_amount ?? 39.90))}/mês.</p>
        <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => void requestBranches()}>Solicitar ao Super Admin</button>
        <p>Após aprovação, autorize a nova assinatura. O novo ciclo começa após o período já pago; os adicionais ficam disponíveis quando o pagamento desse ciclo for confirmado.</p>
        {subscription.branch_requests?.map(request => <p key={request.id}>Adicionais: {request.extra_branches} · {request.status === 'pending' ? 'Aguardando análise' : request.status === 'approved' ? 'Aprovado para contratação' : 'Rejeitado'}{request.reason ? ` · ${request.reason}` : ''}</p>)}
      </section>}
      </div>
      <div className="saas-billing-devices"><DeviceSessions companyId={companyId} isActive={isActive} /></div>
      <div className="saas-billing-main">
      {subscription.provider_cancel_pending && <p role="status">Cancelamento no Mercado Pago em processamento.</p>}
      <div className="subscription-actions">
        {subscription.billing_mode === 'paid' && subscription.status !== 'suspended' && !subscription.provider_cancel_pending &&
          <button className="module-submit-btn" disabled={busy} onClick={() => { setMessage(null); setCheckoutReview(true); }}>{busy ? 'Aguarde...' : subscription.provider_status === 'authorized' ? 'Consultar pagamento no Mercado Pago' : 'Assinar com Mercado Pago'}</button>}
        {subscription.auto_renew && <button type="button" className="module-submit-btn" style={{ background: 'transparent', color: 'inherit', border: '1px solid currentColor' }} disabled={busy} onClick={() => setCancelConfirm(true)}>Cancelar assinatura</button>}
        <button className="rma-advance-btn" disabled={busy || loading} onClick={() => void refresh()}>Atualizar assinatura</button>
      </div>
      <dialog ref={checkoutDialog} className="saas-checkout-dialog" aria-labelledby="saas-checkout-title"
        onClose={() => setCheckoutReview(false)} onCancel={event => { if (busy) event.preventDefault(); }}>
        <div className="module-card saas-checkout-content">
          <div className="saas-checkout-brand"><CreditCard size={24} aria-hidden="true" /><strong>DistriHub</strong></div>
          <h3 id="saas-checkout-title" style={{ margin: 0 }}>Pagamento da assinatura</h3>
          <p style={{ margin: 0 }}>Confira os dados antes de continuar para o Mercado Pago.</p>
          <div className="module-card saas-checkout-summary">
            {subscription.company_name && <strong>{subscription.company_name}</strong>}
            <span>Plano {subscription.plans?.find(plan => plan.id === subscription.plan_id)?.name ?? subscription.plan_id}</span>
            <span>{saasStatusLabels[subscription.status]}</span>
            {alreadyAuthorized && contractedAmount !== undefined && <span>Mensalidade contratada: <strong>{money.format(contractedAmount)}/mês</strong></span>}
            {quotedAmount !== undefined && (!alreadyAuthorized || quotedAmount !== contractedAmount) &&
              <span>Valor da próxima autorização: <strong>{money.format(quotedAmount)}/mês</strong></span>}
            {subscription.next_billing_at && <span>Próxima cobrança: {date(subscription.next_billing_at)}</span>}
          </div>
          <p style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}><ShieldCheck size={20} aria-hidden="true" /> Pagamento seguro via Mercado Pago</p>
          <p style={{ margin: 0 }}>Você será direcionado ao ambiente externo. A confirmação depende do retorno do provedor de pagamento.</p>
          {message && <p role="alert">{message}</p>}
          <button type="button" className="module-submit-btn" disabled={busy || !checkoutAllowed || loading} onClick={() => void checkout()}>{busy ? 'Aguarde...' : 'Continuar para Mercado Pago'}</button>
          <button type="button" className="rma-advance-btn" disabled={busy} onClick={() => setCheckoutReview(false)}>Voltar ao DistriHub</button>
        </div>
      </dialog>
      {cancelConfirm && <div className="module-card">
        <p>Cancelar as próximas cobranças? O acesso permanece até o fim do período contratado.</p>
        <button className="rma-advance-btn" disabled={busy} onClick={cancel}>Confirmar cancelamento</button>
        <button className="rma-advance-btn" disabled={busy} onClick={() => setCancelConfirm(false)}>Voltar</button>
      </div>}
      </div>
      <div className="saas-billing-invoices"><h4>Histórico de Faturas</h4>
      {!subscription.invoices?.length && <p>Nenhuma fatura registrada.</p>}
      {!!subscription.invoices?.length && <div className="stock-table-wrap"><table className="rma-table">
        <thead><tr><th>Período</th><th>Valor</th><th>Status</th><th>Pagamento</th></tr></thead>
        <tbody>{subscription.invoices.map(invoice => <tr key={invoice.id}>
          <td>{date(invoice.period_start)} a {date(invoice.period_end)}</td><td>{money.format(invoice.amount)}</td>
          <td>{saasInvoiceLabels[invoice.status]}</td><td>{date(invoice.paid_at)}</td>
        </tr>)}</tbody>
      </table></div>}
      </div>
    </>}
  </section>;
}
