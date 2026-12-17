import { PrinterSettings } from './PrinterSettings';
import { CompanyRegistration } from '../CompanyRegistration';
import { SharedCheckoutSettings } from './SharedCheckoutSettings';
import { OwnerPasswordSettings } from './OwnerPasswordSettings';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Settings, User, Mail, Phone, Lock, CreditCard,
  Check, X, Crown, Zap, Building2, Receipt, ArrowUpCircle, ArrowDownCircle,
  Shield, Eye, EyeOff, Wallet, Printer, Menu, MonitorSmartphone,
} from 'lucide-react';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import type { PartnerProfile } from '../../types';
import { supabase } from '../../lib/supabase';
import { money, newPasswordError, passwordSaveError } from '../../utils';
import { SaasBillingModule } from './SaasBillingModule';
import type { useSaasSubscription } from '../../hooks/useSaasSubscription';
import { planCatalog, planHighlights, planIds } from '../../lib/planCatalog';

type Props = {
  isActive?: boolean;
  canManageAccount?: boolean;
  separateRepeatedProducts?: boolean;
  onChangeRepeatedProductsMode?: (enabled: boolean) => Promise<void>;
  canManageOwnerPassword?: boolean;
  user: SupabaseUser | null;
  profile: PartnerProfile | null;
  onProfileUpdate: (profile: Partial<PartnerProfile>) => Promise<unknown>;
  branchManagement?: ReactNode;
  saas: ReturnType<typeof useSaasSubscription>;
};

type Plan = {
  id: string;
  name: string;
  price: number;
  features: string[];
  icon: typeof Crown;
  highlighted?: boolean;
};

const planIcons = { basico: Building2, profissional: Zap, enterprise: Crown };
const plans: Plan[] = planIds.map(id => ({
  id,
  ...planCatalog[id],
  icon: planIcons[id],
  highlighted: id === 'profissional',
  features: planHighlights(id),
}));

export function SettingsModule({ user, profile, onProfileUpdate, branchManagement, saas, isActive = true, canManageOwnerPassword = false, canManageAccount = true, separateRepeatedProducts = false, onChangeRepeatedProductsMode }: Props) {
  const [section, setSection] = useState<string | null>(null);
  const categoryMenu = useRef<HTMLElement>(null);
  const focusCategory = useRef<string | null>(null);
  const [accountName, setAccountName] = useState(profile?.account_name ?? '');
  const [whatsapp, setWhatsapp] = useState(profile?.whatsapp ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planRequesting, setPlanRequesting] = useState(false);
  const [planRequestMessage, setPlanRequestMessage] = useState<string | null>(null);
  const [planRequestError, setPlanRequestError] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showPlanModal, setShowPlanModal] = useState<Plan | null>(null);

  const currentPlan = saas.subscription?.effective_plan ?? profile?.subscription_plan ?? 'basico';
  const fullExemption = saas.subscription?.billing_mode === 'exempt' && saas.subscription.full_access;

  const categories = [
    { id: 'account', label: 'Minha conta', icon: User, enabled: true },
    { id: 'branches', label: 'Filiais', icon: Building2, enabled: Boolean(branchManagement) },
    { id: 'security', label: 'Segurança', icon: Shield, enabled: true },
    { id: 'printing', label: 'Impressão', icon: Printer, enabled: true },
    { id: 'cash', label: 'Caixa', icon: Wallet, enabled: Boolean(canManageOwnerPassword && user) },
    { id: 'devices', label: 'Dispositivos', icon: MonitorSmartphone, enabled: Boolean(profile?.id) },
    { id: 'billing', label: 'Assinatura', icon: CreditCard, enabled: true },
    { id: 'invoices', label: 'Faturas', icon: Receipt, enabled: Boolean(profile?.id) },
  ].filter(item => item.enabled);
  const selected = categories.find(item => item.id === section);
  const selectedId = selected?.id;
  useEffect(() => {
    if (!focusCategory.current) return;
    const target = categoryMenu.current?.querySelector<HTMLButtonElement>(`[data-settings-category="${focusCategory.current}"]`);
    focusCategory.current = null;
    target?.focus();
  }, [selectedId]);
  function changeSection(next: string | null) {
    focusCategory.current = next ? 'back' : selectedId ?? null;
    setSection(next);
  }
  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      await onProfileUpdate({
        account_name: accountName || null,
        whatsapp: whatsapp || null,
      });
      window.dispatchEvent(new Event('company-registration-updated'));

      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Não foi possível salvar as configurações.');
    } finally {
      setSaving(false);
    }
  }

  async function handlePasswordChange(newPassword: string) {
    if (!supabase) return;
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw new Error(passwordSaveError(error));
  }

  async function handlePlanChange(plan: Plan) {
    if (!user || !supabase || planRequesting) return;
    setPlanRequesting(true);
    setPlanRequestMessage(null);
    setPlanRequestError(false);
    try {
      const { error: requestError } = await supabase.rpc('request_partner_plan_change', {
        p_requested_plan: plan.id,
      });
      if (requestError) throw requestError;
      setPlanRequestMessage('Solicitação registrada para análise administrativa. A aprovação atualiza o plano, mas não confirma pagamento.');
      setShowPlanModal(null);
    } catch (requestError) {
      setPlanRequestMessage(requestError instanceof Error ? requestError.message : 'Não foi possível solicitar a mudança de plano.');
      setPlanRequestError(true);
    } finally {
      setPlanRequesting(false);
    }
  }

  if (!canManageAccount) return <div className="panel-module settings-module">
    <div className="module-header"><span className="module-icon"><Settings size={20} /></span><div>
      <h3>Configurações do Sistema</h3><p>Configurações de impressão do seu dispositivo</p>
    </div></div>
    <PrinterSettings />
    <p>Senha da conta, assinatura, permissões da equipe e gerenciamento de filiais ficam na Área do proprietário.</p>
  </div>;

  return (
    <div className="panel-module settings-module" data-settings-active={selected?.id ?? 'menu'}>
      <div className="module-header">
        <span className="module-icon"><Settings size={20} /></span>
        <div>
          <h3>Configurações do Sistema</h3>
          <p>Perfil, segurança e gerenciamento de assinatura</p>
        </div>
      </div>

      <style>{`
        .settings-category-menu { display: none; }
        @media (min-width: 768px) {
          .settings-module > [data-settings-section="security"] > .security-card { margin-block-end: 16px; }
          .settings-module > [data-settings-section="cash"] > .module-card + .module-card { margin-block-start: 16px; }
        }
        @media (max-width: 767px) {
          .settings-module > [data-settings-section="security"] > .security-card { margin-block-end: 12px; }
          .settings-module > [data-settings-section="cash"] > .module-card + .module-card { margin-block-start: 12px; }

          .settings-module .settings-category-menu { display: grid; gap: 8px; grid-template-columns: repeat(3,minmax(0,1fr)); }
          .settings-module .settings-category-menu button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; min-width: 0; min-height: 76px; padding: 8px 3px; border: 1px solid var(--panel-theme-border,#30465a); border-radius: 12px; color: var(--panel-theme-text,inherit); background: var(--panel-theme-card,transparent); font-size: 12px; }
          .settings-module .settings-category-menu svg { color: var(--panel-theme-accent,#3b9bed); }
          .settings-module .settings-category-menu .settings-back { grid-column: 1/-1; flex-direction: row; justify-content: flex-start; min-height: 42px; padding: 8px 12px; }
          .settings-module[data-settings-active="menu"] > [data-settings-section] { display: none; }
          ${['printing','cash','branches','account','security','billing','devices','invoices'].map(id => '.settings-module[data-settings-active="'+id+'"] > [data-settings-section]:not([data-settings-section="'+id+'"]):not([data-settings-section="billing-shared"]) { display:none; }').join('\n')}
          .settings-module:not([data-settings-active="billing"]):not([data-settings-active="devices"]):not([data-settings-active="invoices"]) > [data-settings-section="billing-shared"] { display:none; }
          .settings-module[data-settings-active="devices"] .saas-billing-main, .settings-module[data-settings-active="devices"] .saas-billing-invoices,
          .settings-module[data-settings-active="invoices"] .saas-billing-main, .settings-module[data-settings-active="invoices"] .saas-billing-devices,
          .settings-module[data-settings-active="billing"] .saas-billing-devices, .settings-module[data-settings-active="billing"] .saas-billing-invoices { display:none; }
        }
      `}</style>
      <nav ref={categoryMenu} className="settings-category-menu" aria-label="Categorias de configurações">
        {selected ? <button type="button" className="settings-back" data-settings-category="back" onClick={() => changeSection(null)}><Menu size={20} aria-hidden="true" /> Configurações / {selected.label}</button> :
          categories.map(({ id, label, icon: Icon }) => <button type="button" key={id} data-settings-category={id} onClick={() => changeSection(id)}><Icon size={23} aria-hidden="true" />{label}</button>)}
      </nav>
      <div data-settings-section="printing" tabIndex={-1} className="settings-mobile-target"><PrinterSettings /></div>

      {canManageOwnerPassword && user && <div className="settings-mobile-target" data-settings-section="cash" tabIndex={-1}>
        <div className="section-divider"><span className="section-divider-label"><Wallet size={14} /> Caixa</span></div>
        <SharedCheckoutSettings key={user.id} isActive={isActive} />
        {onChangeRepeatedProductsMode && <CheckoutCartModeSettings key={user.id} enabled={separateRepeatedProducts} onChange={onChangeRepeatedProductsMode} />}
      </div>}

      {/* Profile Section */}
      {branchManagement && <div data-settings-section="branches">
        <div className="section-divider settings-mobile-target" data-settings-section="branches" tabIndex={-1}>
          <span className="section-divider-label"><Building2 size={14} /> Filiais</span>
        </div>
        {branchManagement}
      </div>}

      <div data-settings-section="account">
      <div className="section-divider settings-mobile-target" data-settings-section="account" tabIndex={-1}>
        <span className="section-divider-label"><User size={14} /> Perfil da Conta</span>
      </div>

      <div className="module-card settings-account-card">
        <div className="rma-form">
          <label>
            <span className="social-label"><User size={14} /> Nome do Responsável</span>
            <input
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="Seu nome completo"
            />
          </label>
          <label>
            <span className="social-label"><Mail size={14} /> E-mail da Conta</span>
            <input value={user?.email ?? ''} readOnly aria-readonly="true" />
            <small>Este é o e-mail usado para entrar na conta.</small>
          </label>
          <label>
            <span className="social-label"><Phone size={14} /> Telefone / WhatsApp</span>
            <input
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              placeholder="(11) 99999-9999"
            />
          </label>
        </div>
        <div className="otp-actions">
          <button className="module-submit-btn" onClick={handleSave} disabled={saving}>
            {saved ? <><Check size={16} /> Salvo!</> : saving ? 'Salvando...' : <><Check size={16} /> Salvar Configurações</>}
          </button>
        </div>
        {error && <p className="otp-error-msg" role="alert">{error}</p>}
      </div>

      {/* Security Section */}
      {profile?.id && <CompanyRegistration key={profile.id} companyId={profile.id} />}

      </div>
      <div data-settings-section="security">
      <div className="section-divider settings-mobile-target" data-settings-section="security" tabIndex={-1}>
        <span className="section-divider-label"><Shield size={14} /> Segurança</span>
      </div>

      <div className="module-card security-card">
        <div className="security-info">
          <div className="catalog-toggle-icon"><Lock size={20} /></div>
          <div>
            <strong>Senha de login</strong>
            <small>Senha usada para entrar na conta do aplicativo</small>
          </div>
        </div>
        <button className="rma-advance-btn" onClick={() => setShowPasswordModal(true)}>
          <Lock size={14} /> Alterar senha de login
        </button>
      </div>

      {canManageOwnerPassword && <OwnerPasswordSettings />}

      </div>
      {/* SaaS Billing Section */}
      <div data-settings-section="billing">
      <div className="section-divider settings-mobile-target" data-settings-section="billing" tabIndex={-1}>
        <span className="section-divider-label"><CreditCard size={14} /> Assinatura & Faturamento</span>
      </div>

      <div className="module-card subscription-card">
        {planRequestMessage && <p role={planRequestError ? 'alert' : 'status'}>{planRequestMessage}</p>}
        {fullExemption && <p>Sua empresa está isenta de cobrança e possui acesso completo aos recursos.</p>}
        <div className="subscription-actions">
          <button className="rma-advance-btn" disabled={fullExemption || saas.loading} onClick={() => setShowPlanModal(plans.find((p) => p.id !== currentPlan) ?? plans[1])}>
            {currentPlan === 'enterprise' ? <><ArrowDownCircle size={14} /> Downgrade Plano</> : <><ArrowUpCircle size={14} /> Upgrade Plano</>}
          </button>
        </div>
      </div>

      </div>
      {profile?.id && <div data-settings-section="billing-shared"><SaasBillingModule companyId={profile.id} saas={saas} isActive={isActive} /></div>}

      {/* Plan Cards */}
      <div className="plan-cards-grid" data-settings-section="billing">
        {plans.map((plan) => {
          const Icon = plan.icon;
          const isCurrent = plan.id === currentPlan;
          return (
            <div key={plan.id} className={`plan-card ${plan.highlighted ? 'highlighted' : ''} ${isCurrent ? 'current' : ''}`}>
              {plan.highlighted && <span className="plan-badge">Mais Popular</span>}
              {isCurrent && <span className="plan-current-badge">Plano Atual</span>}
              <div className="plan-card-icon"><Icon size={24} /></div>
              <strong>{plan.name}</strong>
              <div className="plan-price">
                <span className="plan-price-value">{money.format(plan.price)}</span>
                <span className="plan-price-period">/mês</span>
              </div>
              <ul className="plan-features">
                {plan.features.map((f, i) => (
                  <li key={i}><Check size={13} /> {f}</li>
                ))}
              </ul>
              {!isCurrent && !fullExemption && (
                <button
                  className={`plan-select-btn ${plan.highlighted ? 'primary' : ''}`}
                  onClick={() => setShowPlanModal(plan)}
                >
                  Selecionar {plan.name}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Password Modal */}
      {showPasswordModal && (
        <PasswordModal
          onClose={() => setShowPasswordModal(false)}
          onSubmit={handlePasswordChange}
        />
      )}

      {/* Plan Change Modal */}
      {showPlanModal && (
        <PlanModal
          plan={showPlanModal}
          currentPlanName={plans.find(plan => plan.id === currentPlan)?.name ?? currentPlan}
          onClose={() => setShowPlanModal(null)}
          onConfirm={() => { void handlePlanChange(showPlanModal); }}
          submitting={planRequesting}
        />
      )}
    </div>
  );
}

function PasswordModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (pw: string) => Promise<void> }) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit() {
    setError(null);
    const invalidPassword = newPasswordError(newPassword);
    if (invalidPassword) { setError(invalidPassword); return; }
    if (newPassword !== confirmPassword) { setError('As senhas não coincidem.'); return; }
    setLoading(true);
    try {
      await onSubmit(newPassword);
      setSuccess(true);
      setTimeout(onClose, 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h4><Lock size={18} /> Alterar senha de login</h4>
          <button className="modal-close" onClick={onClose}><X size={18} /></button>
        </div>
        {success ? (
          <div className="modal-body">
            <div className="otp-sent-hint" style={{ color: '#5bbc87' }}>
              <Check size={16} /> Senha alterada com sucesso!
            </div>
          </div>
        ) : (
          <div className="modal-body">
            <div className="rma-form">
              <label>
                Nova Senha
                <div className="password-input-wrap">
                  <input
                    type={show ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                  <button type="button" className="password-toggle" onClick={() => setShow(!show)}>
                    {show ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
              <label>
                Confirmar Senha
                <input
                  type={show ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </label>
            </div>
            {error && <div className="otp-sent-hint" style={{ color: '#e6706d' }}>{error}</div>}
            <div className="otp-actions">
              <button className="rma-advance-btn" onClick={onClose}>Cancelar</button>
              <button className="module-submit-btn" onClick={handleSubmit} disabled={loading}>
                {loading ? 'Alterando...' : 'Confirmar Alteração'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function PlanModal({ plan, currentPlanName, onClose, onConfirm, submitting }: { plan: Plan; currentPlanName: string; onClose: () => void; onConfirm: () => void; submitting: boolean }) {
  const Icon = plan.icon;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h4><Icon size={18} /> Confirmar Mudança de Plano</h4>
          <button className="modal-close" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          <div className="plan-modal-summary">
            <div className="plan-modal-row">
              <small>Plano Atual</small>
              <strong>{currentPlanName}</strong>
            </div>
            <div className="plan-modal-arrow">→</div>
            <div className="plan-modal-row">
              <small>Novo Plano</small>
              <strong>{plan.name} — {money.format(plan.price)}/mês</strong>
            </div>
          </div>
          <ul className="plan-features">
            {plan.features.map((f, i) => (
              <li key={i}><Check size={13} /> {f}</li>
            ))}
          </ul>
          <div className="otp-sent-hint">
            Esta solicitação não ativa o plano. A alteração só será aplicada após confirmação do pagamento ou aprovação administrativa.
          </div>
          <div className="otp-actions">
            <button className="rma-advance-btn" onClick={onClose}>Cancelar</button>
            <button className="module-submit-btn" onClick={onConfirm} disabled={submitting}>
              <Check size={16} /> {submitting ? 'Enviando...' : 'Solicitar Mudança'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// This operational preference does not change cash sessions or price permissions.
function CheckoutCartModeSettings({ enabled, onChange }: { enabled: boolean; onChange: (enabled: boolean) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  async function change(next: boolean) {
    if (inFlight.current || next === enabled) return;
    inFlight.current = true;
    setSaving(true);
    setFeedback(null);
    try {
      await onChange(next);
      setFeedback({ error: false, text: 'Configuração do PDV salva.' });
    } catch (cause) {
      setFeedback({ error: true, text: cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'Não foi possível salvar a configuração do PDV.' });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  return <section className="module-card pdv-cart-mode-settings">
    <h3>PDV — Produtos repetidos</h3>
    <label className="pdv-cart-mode-toggle">
      <span><strong>Adicionar em linhas separadas</strong><small>Desativado: agrupa as quantidades de produtos com o mesmo preço.</small></span>
      <span className="toggle-switch">
        <input type="checkbox" role="switch" aria-label="Adicionar produtos repetidos em linhas separadas" checked={enabled} disabled={saving} onChange={event => void change(event.target.checked)} />
        <span className="toggle-slider" aria-hidden="true" />
      </span>
    </label>
    <p className="otp-description">Com a opção ativada, a seleção manual cria outra linha para operadores autorizados a editar preços. A leitura de código de barras sempre agrupa unidades de mesmo preço. Válido para todas as filiais da empresa.</p>
    {saving && <p role="status">Salvando configuração…</p>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'otp-error-msg' : undefined}>{feedback.text}</p>}
  </section>;
}
